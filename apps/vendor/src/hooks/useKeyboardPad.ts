import { useEffect, useState } from 'react';
import { Keyboard, LayoutChangeEvent } from 'react-native';

/**
 * How much of a full-screen view the keyboard covers. Edge-to-edge Android no
 * longer shrinks the window for the keyboard, so sheets pinned to the bottom
 * would sit under it. Where the window does shrink, the view is already shorter
 * and this stays 0.
 */
export function useKeyboardPad() {
  const [height, setHeight] = useState(0);
  const [top, setTop] = useState<number | null>(null);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', (e) => setTop(e.endCoordinates.screenY));
    const hide = Keyboard.addListener('keyboardDidHide', () => setTop(null));
    return () => { show.remove(); hide.remove(); };
  }, []);
  return {
    onLayout: (e: LayoutChangeEvent) => setHeight(e.nativeEvent.layout.height),
    pad: top == null || !height ? 0 : Math.max(0, height - top),
    open: top != null,
  };
}
