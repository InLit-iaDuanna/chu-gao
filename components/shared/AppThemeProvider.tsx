"use client";

import { ThemeProvider, useTheme } from "next-themes";
import { useEffect, type ReactNode } from "react";

import { callNative } from "@/lib/native-bridge-lite";

/** In the Android app, keep the status and navigation bars the page colour. */
function NativeThemeSync() {
  const { resolvedTheme } = useTheme();
  useEffect(() => {
    if (!resolvedTheme) return;
    void callNative("app.setTheme", { dark: resolvedTheme !== "light" }, 3_000);
  }, [resolvedTheme]);
  return null;
}

export function AppThemeProvider({ children }: { children: ReactNode }) {
  return (
    <ThemeProvider attribute="class" defaultTheme="dark" enableSystem={false}>
      <NativeThemeSync />
      {children}
    </ThemeProvider>
  );
}
