import type { VelaBridge } from "@vela/ui";

declare global {
  interface Window {
    velaHostEvents?: {
      onExited(handler: (payload: { code: number }) => void): () => void;
    };
  }
}

export type { VelaBridge };
