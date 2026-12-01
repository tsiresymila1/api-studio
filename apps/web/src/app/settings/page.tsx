"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { ExternalLink, Monitor, Moon, Sun } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AccountSection } from "@/components/AccountSection";
import { client } from "@/lib/client";
import type { Session } from "@/lib/types";

export default function SettingsPage() {
  const router = useRouter();
  const { theme, setTheme } = useTheme();
  const [session, setSession] = useState<Session | null>(null);

  useEffect(() => {
    const current = client.auth.session();
    if (!current) { router.replace("/auth/login"); return; }
    setSession(current);
  }, [router]);

  const signOut = async () => {
    await client.auth.logout();
    router.replace("/auth/login");
  };

  if (!session) return <main className="app-shell" />;

  return (
    <main className="mx-auto max-w-3xl p-6">
      <header className="mb-5">
        <h1 className="text-2xl font-semibold">Settings</h1>
        <p className="text-sm text-muted-foreground">Account, appearance and developer tools.</p>
      </header>
      <Tabs defaultValue="account">
        <TabsList>
          <TabsTrigger value="account">Account</TabsTrigger>
          <TabsTrigger value="appearance">Appearance</TabsTrigger>
          <TabsTrigger value="developer">Developer portal</TabsTrigger>
        </TabsList>
        <TabsContent value="account" className="mt-4">
          <AccountSection session={session} onSignOut={signOut} />
        </TabsContent>
        <TabsContent value="appearance" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Theme</CardTitle>
              <CardDescription>Choose how API Studio looks on this device.</CardDescription>
            </CardHeader>
            <CardContent className="flex gap-2">
              <Button variant={theme === "light" ? "default" : "outline"} onClick={() => setTheme("light")}><Sun /> Light</Button>
              <Button variant={theme === "dark" ? "default" : "outline"} onClick={() => setTheme("dark")}><Moon /> Dark</Button>
              <Button variant={theme === "system" ? "default" : "outline"} onClick={() => setTheme("system")}><Monitor /> System</Button>
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="developer" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Developer portal</CardTitle>
              <CardDescription>Manage consumer apps, API keys, tokens and OpenAPI documents.</CardDescription>
            </CardHeader>
            <CardContent>
              <Button onClick={() => { window.location.href = "/developer"; }}>
                Open developer portal <ExternalLink />
              </Button>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </main>
  );
}
