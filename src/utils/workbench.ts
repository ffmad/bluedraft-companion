import { computed, ref, type Ref } from "vue";
import type { InspectorTab } from "../types";

export type PanelSection = "details" | "brain" | "doctor" | "files";
type CanvasTab = Exclude<InspectorTab, PanelSection>;
type View = "model" | "blueprint" | "creation" | "review";

// Main views never own the inspector. Compact layouts open a temporary sheet
// without overriding the desktop user's choice when the window is resized.
export function workbenchNavigation(compact: Ref<boolean>, inspectorInitiallyOpen = true) {
  const mode = ref<View>("model");
  const activeTab = ref<CanvasTab>("blueprint");
  const inspectorTab = ref<PanelSection>("details");
  const desktopOpen = ref(inspectorInitiallyOpen);
  const sheetOpen = ref(false);
  const inspectorOpen = computed({
    get: () => (compact.value ? sheetOpen.value : desktopOpen.value),
    set: (value: boolean) => {
      (compact.value ? sheetOpen : desktopOpen).value = value;
    },
  });

  function openPanel(section: PanelSection) {
    inspectorTab.value = section;
    inspectorOpen.value = true;
  }
  function showPage(tab: CanvasTab) {
    mode.value = tab === "blueprint" || tab === "ecad" ? "blueprint" : "review";
    activeTab.value = tab;
  }
  return { mode, activeTab, inspectorTab, inspectorOpen, openPanel, showPage };
}
