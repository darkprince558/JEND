import React, { createContext, useContext, useState, useCallback } from 'react';

interface ActivityContextType {
  isActive: boolean;
  setActive: (active: boolean) => void;
}

const ActivityContext = createContext<ActivityContextType>({
  isActive: false,
  setActive: () => {},
});

export function ActivityProvider({ children, onActiveChange }: { children: React.ReactNode; onActiveChange?: (active: boolean) => void }) {
  const [isActive, setIsActive] = useState(false);

  const setActive = useCallback((active: boolean) => {
    setIsActive(active);
    onActiveChange?.(active);
  }, [onActiveChange]);

  return (
    <ActivityContext.Provider value={{ isActive, setActive }}>
      {children}
    </ActivityContext.Provider>
  );
}

export function useActivity() {
  return useContext(ActivityContext);
}
