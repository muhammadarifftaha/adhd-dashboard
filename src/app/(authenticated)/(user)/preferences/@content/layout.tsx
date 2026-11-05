import { PreferencesNav } from "@components/preferences/nav";

// The slot's own layout (the doc's "Tab Groups" pattern): navigation on the left, the
// selected page on the right. It stays mounted while you move between sections, so
// only the right-hand side changes.
export default function ContentLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex w-full flex-col gap-4 md:flex-row md:items-start md:gap-8">
      <PreferencesNav hard />
      <div className="flex min-w-0 flex-1 flex-col gap-4">{children}</div>
    </div>
  );
}
