"use client";

// Marketplace mode: Sitecore host connection, then sign-in, then the app. Standalone mode: the app as it always was.

import type { ReactNode } from "react";
import { isMarketplaceMode } from "@/lib/marketplace/config";
import { AuthProvider } from "./providers/auth";
import { MarketplaceProvider } from "./providers/marketplace";

export function AppShell({ children }: { children: ReactNode }) {
  if (!isMarketplaceMode()) return <>{children}</>;
  return (
    <MarketplaceProvider>
      <AuthProvider>{children}</AuthProvider>
    </MarketplaceProvider>
  );
}
