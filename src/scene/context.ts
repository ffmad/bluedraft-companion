import { inject, type InjectionKey, type Ref } from "vue";
import type { useScene } from "./controller";
import type { ProjectSummary } from "../types";
export type Panel = "actions" | "motion" | "objects" | "look" | "shot" | "library" | "camera" | "export" | "takes";
export type Workspace = ReturnType<typeof useScene> & {
  projects: ProjectSummary[];
  panel: Ref<Panel | undefined>;
  toggle: (name: Panel) => void;
};
export const sceneKey: InjectionKey<Workspace> = Symbol("Scene");
export const workspace = () => inject(sceneKey)!;
