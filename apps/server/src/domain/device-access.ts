import { and, eq, or } from 'drizzle-orm';
import { liveProjects } from './live-projects.ts';
import type { DeviceAccess } from '@vibench/http';
import type { Db } from '../db/client.ts';
import { deviceAccess, devices, projects } from '../db/schema.ts';
import type { DispatcherGateway } from '../gateway/gateway.ts';
import type { DeviceService } from './devices.ts';
import type { DeviceChecks } from './device-checks.ts';
import type { Logger } from '../logger.ts';
import { AppError, commandFailed, invalidRequest } from '../errors.ts';

/** Serializes authorization changes with removal, root synchronization and reconnect repair. */
export class DeviceAccessService {
  private db: Db; private gateway: DispatcherGateway; private devices: DeviceService;
  private checks: DeviceChecks; private now: ()=>Date; private logger: Logger;
  private tail: Promise<unknown> = Promise.resolve();
  constructor(db: Db,gateway: DispatcherGateway,devices: DeviceService,checks: DeviceChecks,now:()=>Date,logger:Logger){
    this.db=db;this.gateway=gateway;this.devices=devices;this.checks=checks;this.now=now;this.logger=logger;
  }
  private serial<T>(action:()=>Promise<T>):Promise<T>{
    const task=this.tail.then(action);this.tail=task.catch(()=>{});return task;
  }
  private rows(){return this.db.select().from(deviceAccess).all();}
  private roots(masterId:string){return this.db.select().from(projects).where(and(liveProjects,eq(projects.deviceId,masterId))).all().map(p=>p.path);}
  private pair(subId:string,masterId:string){return and(eq(deviceAccess.subDeviceId,subId),eq(deviceAccess.masterDeviceId,masterId));}
  authorize(subId:string,masterId:string){return this.serial(async()=>{
    if(subId===masterId)throw invalidRequest('不能授权设备访问自己');
    const sub=this.devices.pick(subId),master=this.devices.pick(masterId);
    if(!this.gateway.isOnline(subId)||!this.gateway.isOnline(masterId))throw new AppError(503,'dispatcher_offline','授权需要两台设备都在线');
    if(!master.sshTarget || !sub.sshPublicKey || !/^[A-Za-z0-9_-]+$/.test(subId) || !/^[A-Za-z0-9_-]+$/.test(masterId))throw invalidRequest('需要主设备 SSH 地址和子设备公钥');
    const roots=this.roots(masterId);if(!roots.length)throw invalidRequest('目标设备不是项目主设备');
    const existing=this.rows().find(r=>r.subDeviceId===subId&&r.masterDeviceId===masterId);
    if(existing?.state==='revoking')throw new AppError(409,'access_revoking','撤销尚未完成，请等待主设备重连或再次撤销');
    if(!existing){
      // A lost reply may still have installed the key. Persist cleanup intent BEFORE sending.
      this.db.insert(deviceAccess).values({subDeviceId:subId,masterDeviceId:masterId,state:'revoking',hostKeys:[],authorizedAt:this.now().toISOString()}).run();
      const result=await this.gateway.sendCommand(masterId,'access.authorize',{deviceId:subId,publicKey:sub.sshPublicKey,roots},60000);
      if(!result.ok)throw commandFailed(result.error);
      this.db.update(deviceAccess).set({state:'authorized',hostKeys:result.payload.hostKeys}).where(this.pair(subId,masterId)).run();
    }
    await this.configureNow(subId,true);await this.refresh(subId);
    this.devices.publish(masterId);this.devices.publish(subId);
    return this.checks.detail(subId);
  });}
  revoke(subId:string,masterId:string){return this.serial(async()=>{
    this.devices.pick(subId);this.devices.pick(masterId);await this.revokeNow(subId,masterId);
    await this.configureNow(subId,true);await this.refresh(subId);
  });}
  private async revokeNow(subId:string,masterId:string){
    if(!this.rows().some(r=>r.subDeviceId===subId&&r.masterDeviceId===masterId))return;
    this.db.update(deviceAccess).set({state:'revoking'}).where(this.pair(subId,masterId)).run();
    this.devices.publish(subId);this.devices.publish(masterId);
    if(!this.gateway.isOnline(masterId))return;
    const result=await this.gateway.sendCommand(masterId,'access.revoke',{deviceId:subId});
    if(!result.ok)throw commandFailed(result.error);
    this.db.delete(deviceAccess).where(this.pair(subId,masterId)).run();
  }
  remove(subId:string,finish:()=>void){return this.serial(async()=>{
    for(const row of this.rows().filter(r=>r.subDeviceId===subId))await this.revokeNow(subId,row.masterDeviceId);
    finish();
  });}
  syncRoots(masterId:string){return this.serial(()=>this.syncNow(masterId));}
  private async syncNow(masterId:string){
    if(!this.gateway.isOnline(masterId)||!this.rows().some(r=>r.masterDeviceId===masterId))return;
    const result=await this.gateway.sendCommand(masterId,'access.sync',{roots:this.roots(masterId)});if(!result.ok)throw commandFailed(result.error);
  }
  configure(subId:string){return this.serial(()=>this.configureNow(subId));}
  targetChanged(masterId:string){return this.serial(async()=>{
    for(const row of this.rows().filter(r=>r.masterDeviceId===masterId)){await this.configureNow(row.subDeviceId,true);await this.refresh(row.subDeviceId);}
  });}
  private async configureNow(subId:string,force=false){
    if(!this.gateway.isOnline(subId))return;
    const rows=this.rows().filter(r=>r.subDeviceId===subId);if(!rows.length&&!force)return;
    const masters=rows.filter(r=>r.state==='authorized').flatMap(row=>{
      const master=this.devices.pick(row.masterDeviceId);
      return master.sshTarget?[{deviceId:master.id,sshTarget:master.sshTarget,hostKeys:row.hostKeys}]:[];
    });
    // An old successful probe must not authorize execution after configuration changes.
    this.checks.invalidate(subId);
    const sub=this.devices.pick(subId);
    if(sub.checkReport)this.db.update(devices).set({checkReport:{...sub.checkReport,items:sub.checkReport.items.filter(i=>!i.id.startsWith('master:'))}}).where(eq(devices.id,subId)).run();
    const result=await this.gateway.sendCommand(subId,'access.configure',{masters});if(!result.ok)throw commandFailed(result.error);
  }
  onReady(deviceId:string){return this.serial(async()=>{
    for(const row of this.rows().filter(r=>r.masterDeviceId===deviceId&&r.state==='revoking')){
      await this.revokeNow(row.subDeviceId,deviceId);
      if(!this.db.select().from(devices).where(eq(devices.id,row.subDeviceId)).get()?.removedAt){await this.configureNow(row.subDeviceId,true);await this.refresh(row.subDeviceId);}
    }
    await this.syncNow(deviceId);await this.configureNow(deviceId);
  });}
  private async refresh(id:string){
    if(!this.gateway.isOnline(id))return;
    try {await this.checks.run(id);}catch(error){this.logger.warn('access check failed',{deviceId:id,error:String(error)});}
  }
  detail(deviceId:string):DeviceAccess {
    const sub=this.devices.pick(deviceId),rows=this.rows();
    const masters=[...new Set(this.db.select().from(projects).where(liveProjects).all().map(p=>p.deviceId))].filter(id=>id!==deviceId);
    return {
      subDevices:rows.filter(r=>r.masterDeviceId===deviceId).map(r=>({deviceId:r.subDeviceId,name:this.db.select().from(devices).where(eq(devices.id,r.subDeviceId)).get()!.name,state:r.state,authorizedAt:r.authorizedAt})),
      masters:masters.map(id=>{
        const row=rows.find(r=>r.masterDeviceId===id&&r.subDeviceId===deviceId),master=this.devices.pick(id);
        const checks=sub.checkReport?.items.filter(i=>i.id.startsWith(`master:${id}:`))??[];
        const ssh=checks.find(i=>i.id===`master:${id}:ssh`),failed=checks.find(i=>i.status!=='pass');
        return {deviceId:id,name:master.name,state:row?.state??'unauthorized',connection:row?.state!=='authorized'||!ssh?'unchecked':failed?'failed':'connected',...(row?.state==='authorized'&&failed?.detail?{detail:failed.detail}:{}),checkedAt:sub.checkReport?.checkedAt??null,stale:!this.gateway.isOnline(deviceId)||!this.gateway.isOnline(id)||!sub.checkReport||Date.parse(sub.checkReport.checkedAt)<Date.parse(sub.lastConnectedAt??'')};
      }),
    };
  }
}
