import { useLayoutEffect } from 'react';

type AttachScreenshot = (file: File, failure: string) => Promise<boolean>;

declare global {
  interface Window {
    __BOLT_ATTACH_SCREENSHOT__?: AttachScreenshot;
  }
}

export const ScreenshotStateManager = ({ add }: { add: AttachScreenshot }) => {
  useLayoutEffect(() => {
    window.__BOLT_ATTACH_SCREENSHOT__ = add;

    return () => {
      if (window.__BOLT_ATTACH_SCREENSHOT__ === add) {
        delete window.__BOLT_ATTACH_SCREENSHOT__;
      }
    };
  }, [add]);

  return null;
};
