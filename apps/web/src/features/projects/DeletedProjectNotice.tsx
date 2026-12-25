import { Link } from 'react-router';
import { paths } from '@/app/paths.ts';
import { useDeletedProject } from '@/app/queries.ts';

/** Over what an old link leads to, once its Project was deleted: it is read only, and where to undo that. */
export function DeletedProjectNotice({ projectId }: { projectId: string | undefined }) {
  const project = useDeletedProject(projectId);
  if (!project) return null;
  return (
    <p
      role="status"
      // The class: a row of its own under the head of the Thread (setup-guide.css).
      className="deleted-project shrink-0 border-b border-[#ecdcb8] bg-[#fdf6e4] px-4 py-2 text-[13px] leading-5 text-[#6b4a00] dark:border-[#4a3d20] dark:bg-[#2c2618] dark:text-[#e6cf9a]"
    >
      这个 Project 已经删除，这里只能看。
      <Link to={paths.projects({ deleted: project.id })} className="ml-1 underline underline-offset-4">
        去恢复
      </Link>
    </p>
  );
}
