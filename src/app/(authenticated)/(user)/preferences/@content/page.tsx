import { PreferenceSectionPage } from "@components/preferences/sections";
import { INDEX_PREFERENCE_SLUG } from "@lib/schema/preferences";

// /preferences itself shows the first section directly, so no redirect is needed.
export default function PreferencesIndex() {
  return <PreferenceSectionPage slug={INDEX_PREFERENCE_SLUG} />;
}
