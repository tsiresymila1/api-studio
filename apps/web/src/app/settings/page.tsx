"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { Monitor, Moon, Sun, UserRound, Settings2, Braces } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { StandaloneShell } from "@/components/StandaloneShell";
import { DeveloperPortal } from "@/components/DeveloperPortal";
import { client } from "@/lib/client";

export default function SettingsPage() {
  const router = useRouter();
  const { theme, setTheme } = useTheme();

  useEffect(() => {
    if (!client.auth.session()) router.replace("/auth/login");
  }, [router]);

  const session = client.auth.session();

  return (
    <StandaloneShell active="settings" title="Settings">
      <div className="m-4 max-w-4xl">
        <Tabs defaultValue="settings">
          <TabsList>
            <TabsTrigger value="settings"><Settings2 /> Settings</TabsTrigger>
            <TabsTrigger value="account"><UserRound /> Account</TabsTrigger>
            <TabsTrigger value="developer"><Braces /> Developer portal</TabsTrigger>
          </TabsList>
          <TabsContent value="settings" className="mt-4">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Appearance</CardTitle>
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
                <CardDescription>Your identity in this control plane.</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                <div>
                  <p className="font-medium">{session?.user.name ?? "Studio user"}</p>
                  <p className="text-sm text-muted-foreground">{session?.user.email}</p>
                </div>
                <Button
                  variant="destructive"
                  className="self-start"
                  onClick={() => void client.auth.logout().then(() => router.replace("/auth/login"))}
                >
                  Sign out
                </Button>
              </CardContent>
            </Card>
          </TabsContent>
          <TabsContent value="developer" className="mt-4">
            <DeveloperPortal />
          </TabsContent>
        </Tabs>
      </div>
    </StandaloneShell>
  );
}
