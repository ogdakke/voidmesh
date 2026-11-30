import type { ReactNode } from "react";

export interface MobileBottomBarTab<T extends string> {
  value: T;
  /** Short visible caption under the icon; `value` stays the accessible name in the rail. */
  label: string;
  icon: ReactNode;
  disabled?: boolean | undefined;
}

export interface MobileBottomBarProps<T extends string> {
  tabs: readonly MobileBottomBarTab<T>[];
  value: T | null;
  onChange: (value: T) => void;
}
