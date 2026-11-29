"use client";

import { useState, type FormEvent } from "react";
import { KeyRound, LogIn, UserPlus } from "lucide-react";
import { client, CONTROL_PLANE_URL, failureMessage } from "@/lib/client.ts";
import type { Session } from "@/lib/types.ts";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";

export function AuthPanel({ onAuthenticated }: { onAuthenticated: (session: Session) => void }) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    const result =
      mode === "register"
        ? await client.auth.register(email, password, name || undefined)
        : await client.auth.login(email, password);
    setBusy(false);
    if (result.ok) onAuthenticated({ token: result.data.token, user: result.data.user });
    else setError(failureMessage(result.error));
  };

  return (
    <main className="auth-screen">
      <Card className="w-full max-w-md">
        <CardHeader>
          <div className="mb-2 flex size-10 items-center justify-center rounded-xl bg-primary text-primary-foreground">
            <KeyRound />
          </div>
          <CardTitle className="text-xl">API Studio</CardTitle>
          <CardDescription>Design, test and publish APIs visually.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="mb-4 grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
            <Button
              type="button"
              size="sm"
              variant={mode === "login" ? "default" : "ghost"}
              onClick={() => { setMode("login"); setError(""); }}
            >
              <LogIn data-icon="inline-start" /> Sign in
            </Button>
            <Button
              type="button"
              size="sm"
              variant={mode === "register" ? "default" : "ghost"}
              onClick={() => { setMode("register"); setError(""); }}
            >
              <UserPlus data-icon="inline-start" /> Register
            </Button>
          </div>

          <form onSubmit={submit} className="flex flex-col gap-4">
            {mode === "register" ? (
              <div className="flex flex-col gap-2">
                <Label htmlFor="name">Display name (optional)</Label>
                <Input
                  id="name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Ada Lovelace"
                />
              </div>
            ) : null}
            <div className="flex flex-col gap-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@example.com"
                autoComplete="email"
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                type="password"
                required
                minLength={mode === "register" ? 8 : undefined}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="********"
                autoComplete={mode === "login" ? "current-password" : "new-password"}
              />
            </div>
            {error ? (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
            <Button className="w-full" type="submit" disabled={busy}>
              {busy ? "Working…" : mode === "login" ? "Sign in" : "Create account"}
            </Button>
          </form>

          <Separator className="my-4" />
          <button
            type="button"
            className="link-button"
            onClick={() => { setEmail("seed@example.com"); setPassword("password123"); setError(""); }}
          >
            Use local demo credentials
          </button>
          <p className="mt-1 text-xs text-muted-foreground">Control plane: {CONTROL_PLANE_URL}</p>
        </CardContent>
      </Card>
    </main>
  );
}
