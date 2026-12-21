export interface SigningPlan {
  sign: boolean;
  notarize: boolean;
  mode: 'unsigned' | 'windows-post-sign' | 'mac-keychain' | 'mac-csc-link';
  env: Record<string, string | undefined>;
  args: string[];
  errors: string[];
  notes: string[];
}
export function trimSecret<T extends string | undefined>(v: T): T;
export function signingPlan(env: Record<string, string | undefined>, platform?: NodeJS.Platform): SigningPlan;
export function describePlan(plan: SigningPlan): string;
