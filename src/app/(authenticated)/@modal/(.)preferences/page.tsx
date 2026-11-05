import { PreferenceSectionPage } from "@components/preferences/sections";
import { INDEX_PREFERENCE_SLUG } from "@lib/schema/preferences";

// /preferences itself is the first section, as on the full page.
export default function PreferencesModalIndex() {
  return <PreferenceSectionPage slug={INDEX_PREFERENCE_SLUG} />;
}
