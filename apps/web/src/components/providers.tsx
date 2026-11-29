"use client";

import { ThemeProvider as NextThemesProvider } from "next-themes";
import type { ComponentProps } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ConfirmProvider } from "./confirm-dialog";

export function Providers({ children }: ComponentProps<typeof NextThemesProvider>) {
  return (
    <NextThemesProvider
      attribute="class"
      defaultTheme="light"
      enableSystem
      disableTransitionOnChange
    >
      <TooltipProvider><ConfirmProvider>{children}</ConfirmProvider></TooltipProvider>
    </NextThemesProvider>
  );
}
