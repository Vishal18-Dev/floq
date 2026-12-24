import { createContext, useContext, useEffect, useRef } from 'react';
import { BackHandler } from 'react-native';

/** False for a screen that stays mounted behind another tab, so its open sheets
 *  don't catch the back button meant for the tab in front. */
export const BackScope = createContext(true);

/** Android's back button closes this sheet or screen instead of leaving floq.
 *  The one opened last answers first. */
export function useBack(onBack: () => void, active = true) {
  const inFront = useContext(BackScope);
  const latest = useRef(onBack);
  latest.current = onBack;
  const on = active && inFront;
  useEffect(() => {
    if (!on) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { latest.current(); return true; });
    return () => sub.remove();
  }, [on]);
}
