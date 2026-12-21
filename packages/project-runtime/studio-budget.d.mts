export const callCaps: readonly number[];
export const defaultCalls: number;
export function studioAllowance(value?: number): number;
export function recommendCalls(scope?: {photoTarget?:string;detail?:string;motion?:string;cutaway?:boolean;purpose?:string}, photos?: number, pins?: number): number;
export function phaseBudget(cap?:number): {limit:number; reserve:number; aim:number};
