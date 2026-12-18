// Concurrent callers share one detection. A CLI that isn't usable yet is detected again on the next call, so the user
// can install it while the app runs.
import type { DetectedCli } from "./index";

export function createCliDetection(own: () => string | null, detect: (own: string | null) => Promise<DetectedCli>) {
  let detection: Promise<DetectedCli> | undefined;
  let detectedFor: string | null = null;
  return {
    get(): Promise<DetectedCli> {
      const chosen = own();
      if (chosen !== detectedFor) {
        detection = undefined;
        detectedFor = chosen;
      }
      detection ??= detect(chosen).then((d) => {
        if (!d.cli) detection = undefined;
        return d;
      });
      return detection;
    },
    reset() {
      detection = undefined;
    },
  };
}
