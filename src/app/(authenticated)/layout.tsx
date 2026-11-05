import DashboardHeader from "@/components/dashboard/header";
import VerifyEmailBanner from "@/components/auth/verify-email-banner";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export default function ProtectedLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="min-h-screen w-full bg-neutral-100 dark:bg-neutral-900 flex flex-col">
      <VerifyEmailBanner />
      <DashboardHeader />

      {children}
    </div>
  );
}
