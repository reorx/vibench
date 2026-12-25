import { Link } from 'react-router';
import { useInterfacePaths } from '@/app/interface.ts';
import { Page, TopBar } from '@/components/panel.tsx';
import { CliClientSection } from '@/features/account/CliClientSection.tsx';
import { PasskeySection } from '@/features/account/PasskeySection.tsx';

/**
 * 账号: 登录 in the menu, on a phone and a desktop alike. It lays out the account's sections, one under the other:
 * the passkeys and the command-line clients. Older notifications still open it, so it says where theirs went.
 */
export function AccountPage() {
  const paths = useInterfacePaths();
  return (
    <>
      <TopBar crumbs={[{ label: '账号' }]} />
      <Page className="space-y-6">
        <PasskeySection />
        <CliClientSection />
        <p className="text-[0.8125rem] leading-relaxed text-muted-foreground">
          通知和提示音在
          <Link to={paths.notifications()} className="text-foreground underline underline-offset-3">
            「通知」页
          </Link>
          里设置。
        </p>
      </Page>
    </>
  );
}
