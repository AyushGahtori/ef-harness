/** Declarations for pipe-name.mjs, the one rule for a profile's pipe name. */
export declare const DEV_PROFILE_NAME: string;
export declare const PROD_PROFILE_NAME: string;
export declare const DEV_PIPE_PREFIX: string;
export declare const PROD_PIPE_PREFIX: string;
export declare function defaultLocalAppData(env: Record<string, string | undefined>, homedir: string): string;
export declare function sanitizePipeUser(userName: string | undefined): string;
export declare function profileKey(profileDir: string): string;
export declare function pipeLeafForProfile(input: { profileDir: string; userName: string; localAppData: string }): string;
export declare function servedOtherProfile(served: unknown, expected: string): string | null;
export declare function profileMismatchMessage(servedProfile: string): string;
export declare function pipePathForProfile(input: {
  profileDir: string;
  userName: string;
  localAppData: string;
  platform: string;
}): string;
