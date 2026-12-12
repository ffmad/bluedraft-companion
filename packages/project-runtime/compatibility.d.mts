type ProjectEngine = { engine?: string; minEngine?: string };
export const policy: Readonly<{ cliRange: string; bakerRange: string; projectFormat: number }>;
export const baseline: string;
export function requireTool(tool: "bluedraft" | "bluedraft-baker", value: string): string;
export function requireProject(pkg: ProjectEngine, running?: string): string;
export function provenance(current: ProjectEngine | null, engine: string | undefined, changed: boolean): {engine: string; minEngine?: string};
