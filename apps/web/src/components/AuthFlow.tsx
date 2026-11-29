"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Workflow } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { client, failureMessage } from "@/lib/client";

export function AuthFlow({ mode }: { mode: "login" | "register" }) {
  const router = useRouter();
  const rawNext = typeof window === "undefined" ? "" : new URLSearchParams(window.location.search).get("next") ?? "";
  const next = rawNext.startsWith("/") && !rawNext.startsWith("//") ? rawNext : "/";
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [workspaceName, setWorkspaceName] = useState("My workspace");
  const [projectName, setProjectName] = useState("My project");
  const [onboarding, setOnboarding] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    const result = mode === "login"
      ? await client.auth.login(email, password)
      : await client.auth.register(email, password, name.trim() || undefined);
    setBusy(false);
    if (!result.ok) {
      setError(failureMessage(result.error));
      return;
    }
    if (mode === "login") {
      router.replace(next);
      return;
    }
    setOnboarding(true);
  };

  const finish = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    const workspace = await client.workspaces.create(workspaceName.trim());
    setBusy(false);
    if (!workspace.ok) {
      setError(failureMessage(workspace.error));
      return;
    }
    setBusy(true);
    const project = await client.projects.create(workspace.data.id, projectName.trim());
    setBusy(false);
    if (!project.ok) {
      setError(failureMessage(project.error));
      return;
    }
    router.replace(
      next === "/"
        ? `/ws/${workspace.data.id}/project/${project.data.id}/workflows`
        : next,
    );
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-muted/30 p-6">
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <span className="mx-auto mb-2 flex size-10 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Workflow size={20} />
          </span>
          <CardTitle>{onboarding ? "Set up your workspace" : mode === "login" ? "Welcome back" : "Create your account"}</CardTitle>
          <CardDescription>
            {onboarding
              ? "These names can be changed later in the Workspace page."
              : mode === "login"
                ? "Sign in to continue to API Studio."
                : "Register, then choose your default workspace and project."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {onboarding ? (
            <form onSubmit={(event) => void finish(event)} className="flex flex-col gap-3">
              <div className="flex flex-col gap-1">
                <Label htmlFor="workspace-name">Default workspace</Label>
                <Input id="workspace-name" value={workspaceName} onChange={(e) => setWorkspaceName(e.target.value)} required />
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor="project-name">Default project</Label>
                <Input id="project-name" value={projectName} onChange={(e) => setProjectName(e.target.value)} required />
              </div>
              {error ? <p className="text-sm text-destructive">{error}</p> : null}
              <Button type="submit" disabled={busy}>{busy ? "Creating…" : "Create and open studio"}</Button>
            </form>
          ) : (
            <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
              {mode === "register" ? (
                <div className="flex flex-col gap-1">
                  <Label htmlFor="auth-name">Name</Label>
                  <Input id="auth-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ada Lovelace" />
                </div>
              ) : null}
              <div className="flex flex-col gap-1">
                <Label htmlFor="auth-email">Email</Label>
                <Input id="auth-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" required />
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor="auth-password">Password</Label>
                <Input id="auth-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password" required />
              </div>
              {error ? <p className="text-sm text-destructive">{error}</p> : null}
              <Button type="submit" disabled={busy}>{busy ? "Please wait…" : mode === "login" ? "Sign in" : "Create account"}</Button>
              <Link
                href={mode === "login" ? "/auth/register" : "/auth/login"}
                className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline"
              >
                <ArrowLeft size={14} />
                {mode === "login" ? "No account? Register" : "Have an account? Sign in"}
              </Link>
            </form>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
