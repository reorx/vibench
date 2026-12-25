import type {TunnelBudget} from './budget.ts';
import type {Authenticated} from '../auth/service.ts';
type Identity = Pick<Authenticated,'loginHash'|'passkeyId'|'expiresAt'>;
/** A push channel whose sessions can be replaced while it stays open. */
export interface Channel {id:string;replaceSessions:(sessionIds:string[])=>string[]}
interface Entry {identity:Identity;expiresAt:number;close:()=>void;channel?:Channel}
/** setTimeout waits at most this long; a later expiry is reached in steps. */
const MAX_TIMER_MS = 2**31-1;
/**
 * Every open push channel and bound device channel, by the login it runs on. A revocation (passkey
 * deleted, logout, password reset, host left) closes them at once, without waiting for a request; a
 * login's expiry closes them by timer. Renewing a login moves its deadline. With `recheckMs`, a login
 * that left the database some other way is caught within that long (`recheck`).
 */
export class StreamRegistry {
  private entries = new Set<Entry>();
  private timer: NodeJS.Timeout|undefined;
  private rechecking: NodeJS.Timeout|undefined;
  private readonly now:()=>Date;
  private readonly isActive:(loginHash:string)=>boolean;
  private readonly recheckMs:number|undefined;
  constructor(options:{now?:()=>Date;isActive?:(loginHash:string)=>boolean;recheckMs?:number} = {}) {
    this.now = options.now ?? (()=>new Date());
    this.isActive = options.isActive ?? (()=>true);
    this.recheckMs = options.recheckMs;
  }
  get size():number { return this.entries.size; }
  /** Rechecks the login after adding it, so a revocation between authenticating and registering still closes it. */
  register(identity:Identity,close:()=>void,channel?:Channel):()=>void {
    const entry = {identity,expiresAt:Date.parse(identity.expiresAt),close,channel};
    this.entries.add(entry);
    if (!this.isActive(identity.loginHash)) {
      this.closeMatching(one=>one===entry);
      return () => {};
    }
    this.arm();
    this.watch();
    return () => { this.entries.delete(entry); };
  }
  /** Whether this login has the open channel `id`. */
  has(id:string,loginHash:string):boolean {
    return [...this.entries].some(({identity,channel})=>channel?.id===id && identity.loginHash===loginHash);
  }
  /** The sessions the open channel `id` now holds; undefined when this login has no such channel. */
  replaceSessions(id:string,loginHash:string,sessionIds:string[]):string[]|undefined {
    for (const {identity,channel} of this.entries)
      if (channel?.id===id && identity.loginHash===loginHash) return channel.replaceSessions(sessionIds);
    return undefined;
  }
  /**
   * Closes everything whose login is no longer active, however it went. The revocation hook only hears
   * changes made in this process; a command line that found no owner socket (another state dir, or the
   * relay module failed to start) writes the database itself (security review #13). One indexed read
   * per login.
   */
  recheck():void {
    const active = new Map<string,boolean>();
    const gone = (hash:string) => {
      if (!active.has(hash)) active.set(hash,this.isActive(hash));
      return !active.get(hash);
    };
    this.closeMatching(entry=>gone(entry.identity.loginHash));
    if (!this.entries.size) { clearInterval(this.rechecking); this.rechecking = undefined; }
  }
  renew(loginHash:string,expiresAt:string):void {
    for (const entry of this.entries) if (entry.identity.loginHash===loginHash) entry.expiresAt = Date.parse(expiresAt);
    this.arm();
  }
  closeByLogin(hash:string):void { this.closeMatching(entry=>entry.identity.loginHash===hash); }
  closeByLogins(hashes:Iterable<string>):void {
    const set = new Set(hashes);
    this.closeMatching(entry=>set.has(entry.identity.loginHash));
  }
  closeByPasskey(id:string):void { this.closeMatching(entry=>entry.identity.passkeyId===id); }
  /** Closes everything whose login has expired by now. */
  sweep():void {
    const now = this.now().getTime();
    this.closeMatching(entry=>entry.expiresAt<=now);
    this.arm();
  }
  close():void {
    clearTimeout(this.timer);
    this.timer = undefined;
    clearInterval(this.rechecking);
    this.rechecking = undefined;
    this.closeMatching(()=>true);
  }
  /** Rechecks only while something is registered: an idle registry reads nothing. */
  private watch():void {
    if (this.recheckMs===undefined || this.rechecking) return;
    this.rechecking = setInterval(()=>this.recheck(),this.recheckMs);
    this.rechecking.unref();
  }
  private arm():void {
    clearTimeout(this.timer);
    this.timer = undefined;
    let next = Infinity;
    for (const entry of this.entries) if (entry.expiresAt<next) next = entry.expiresAt;
    if (!Number.isFinite(next)) return;
    const delay = Math.min(MAX_TIMER_MS,Math.max(0,next-this.now().getTime()));
    this.timer = setTimeout(()=>this.sweep(),delay);
    this.timer.unref();
  }
  private closeMatching(matches:(entry:Entry)=>boolean):void {
    for (const entry of [...this.entries]) if (matches(entry)) {
      this.entries.delete(entry);
      entry.close();
    }
  }
}
const BUDGET = 1024*1024;
const encoder = new TextEncoder();
/** The ReadableStream queue includes ready and the chunk currently waiting for a reader. No unbounded write promises. */
export function createEventStream(options:{
  ready:unknown; signal:AbortSignal; pingMs:number; subscribe:(send:(event:unknown)=>void)=>()=>void;
  registry:StreamRegistry; identity:Identity; budget?:TunnelBudget; channel?:Channel;
}):ReadableStream<Uint8Array> {
  let disposed = false;
  let reserved = false;
  let unsubscribe: (()=>void)|undefined;
  let unregister: (()=>void)|undefined;
  let ping: NodeJS.Timeout|undefined;
  let controller:ReadableStreamDefaultController<Uint8Array>;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (reserved) { options.budget!.release(BUDGET); reserved = false; }
    clearInterval(ping);
    unsubscribe?.();
    unregister?.();
    options.signal.removeEventListener('abort',close);
  };
  const close = () => { if (!disposed) { dispose(); controller.error(Error('stream_closed')); } };
  const send = (value:unknown) => {
    if (disposed) return;
    const bytes = encoder.encode(`data: ${JSON.stringify(value)}\n\n`);
    if (bytes.length > (controller.desiredSize ?? 0)) {
      dispose();
      controller.error(Error('stream_limit'));
      return;
    }
    controller.enqueue(bytes);
  };
  return new ReadableStream<Uint8Array>({
    start(value) {
      controller = value;
      options.signal.addEventListener('abort',close,{once:true});
      if (options.signal.aborted) { dispose(); controller.close(); return; }
      if (options.budget) {
        try { options.budget.reserve(BUDGET); reserved = true; }
        catch { dispose(); controller.error(Error('stream_limit')); return; }
      }
      send(options.ready);
      if (disposed) return;
      unregister = options.registry.register(options.identity,close,options.channel);
      unsubscribe = options.subscribe(send);
      // subscribe may synchronously overflow/abort before returning its cleanup.
      if (disposed) { unsubscribe(); return; }
      ping = setInterval(()=>send({type:'ping'}),options.pingMs);
    },
    cancel:dispose,
  },{highWaterMark:BUDGET,size:chunk=>chunk.byteLength});
}
