import { Plus } from 'lucide-react';

/** In place of the lists while there is no project at all. */
export function NoProject({ add }: { add: () => void }) {
  return (
    <div className="dk-zero">
      <h2>先添加一个项目</h2>
      <p>
        项目是你 Mac 上的一个文件夹，可以是代码仓库，也可以是文档文件夹。添加之后，写一句话就能开一个 Coordinator，也能随手记 Issue。
      </p>
      <button type="button" onClick={add}>
        <Plus size={16} />
        添加项目
      </button>
    </div>
  );
}
