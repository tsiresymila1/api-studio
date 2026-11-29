"use client";

import { useTheme } from "next-themes";
import { LogOut, Monitor, Moon, ShieldCheck, Sun, UserRound } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { Session } from "@/lib/types";
import { useConfirm } from "./confirm-dialog";

const THEMES = [
  { id: "light", label: "Light", icon: Sun },
  { id: "dark", label: "Dark", icon: Moon },
  { id: "system", label: "System", icon: Monitor },
] as const;

export function AccountSection({
  session,
  onSignOut,
}: {
  session: Session;
  onSignOut: () => Promise<void>;
}) {
  const { theme, setTheme } = useTheme();
  const confirm = useConfirm();
  const initial = (session.user.name ?? session.user.email).trim().charAt(0).toUpperCase();

  const signOut = async () => {
    if (!(await confirm({
      title: "Sign out of API Studio?",
      description: "You will need to sign in again to access this workspace.",
      confirmLabel: "Sign out",
      destructive: true,
    }))) return;
    await onSignOut();
  };

  return (
    <div className="admin-scroll-area h-full">
      <div className="mx-auto flex max-w-2xl flex-col gap-4 p-4">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base"><UserRound /> Account</CardTitle>
            <CardDescription>Your identity and profile in this control plane.</CardDescription>
          </CardHeader>
          <CardContent className="flex items-center gap-4">
            <div className="flex size-14 shrink-0 items-center justify-center rounded-full bg-primary text-xl font-semibold text-primary-foreground">
              {initial}
            </div>
            <div className="min-w-0">
              <p className="truncate text-base font-medium">{session.user.name ?? "Studio user"}</p>
              <p className="truncate text-sm text-muted-foreground">{session.user.email}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Member since {new Date(session.user.created_at).toLocaleDateString()}
              </p>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Appearance</CardTitle>
            <CardDescription>Choose how API Studio looks on this device.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {THEMES.map((item) => (
              <Button
                key={item.id}
                variant={theme === item.id ? "default" : "outline"}
                onClick={() => setTheme(item.id)}
              >
                <item.icon /> {item.label}
              </Button>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base"><ShieldCheck /> Session</CardTitle>
            <CardDescription>Signing out clears the local session on this device.</CardDescription>
          </CardHeader>
          <CardContent>
            <Button variant="destructive" onClick={() => void signOut()}>
              <LogOut /> Sign out
            </Button>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
