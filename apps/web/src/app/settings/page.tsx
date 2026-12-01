"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { Monitor, Moon, Sun } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { StandaloneShell } from "@/components/StandaloneShell";
import { client } from "@/lib/client";

export default function SettingsPage() {
  const router = useRouter();
  const { theme, setTheme } = useTheme();

  useEffect(() => {
    if (!client.auth.session()) router.replace("/auth/login");
  }, [router]);

  return (
    <StandaloneShell active="settings" title="Settings">
      <div className="m-4 max-w-3xl">
        <Tabs defaultValue="appearance">
          <TabsList>
            <TabsTrigger value="appearance">Appearance</TabsTrigger>
            <TabsTrigger value="account">Account</TabsTrigger>
          </TabsList>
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
          <TabsContent value="account" className="mt-4">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Account</CardTitle>
                <CardDescription>Sign out from this device.</CardDescription>
              </CardHeader>
              <CardContent>
                <Button variant="destructive" onClick={() => void client.auth.logout().then(() => router.replace("/auth/login"))}>
                  Sign out
                </Button>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>
    </StandaloneShell>
  );
}
