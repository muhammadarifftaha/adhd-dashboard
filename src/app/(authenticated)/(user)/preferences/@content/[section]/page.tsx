import { PreferenceSectionBySegment } from "@components/preferences/sections";

export default async function PreferencesSection({
  params,
}: {
  params: Promise<{ section: string }>;
}) {
  const { section } = await params;
  return <PreferenceSectionBySegment segment={section} />;
}
