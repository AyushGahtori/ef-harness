/** Declarations for pipe-rule.mjs, the import-free form of the pipe-name rule. */
export declare const DEV_PROFILE_NAME: string;
export declare const PROD_PROFILE_NAME: string;
export declare const DEV_PIPE_PREFIX: string;
export declare const PROD_PIPE_PREFIX: string;
export declare function sanitizePipeUser(userName: string | undefined): string;
export declare function pipeLeafWith(
  input: { profileDir: string; userName: string; localAppData: string },
  pieces: {
    resolve: (dir: string) => string;
    join: (...parts: string[]) => string;
    sha256Hex: (text: string) => string;
  },
): string;
