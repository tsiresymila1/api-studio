"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Boxes, KeyRound, Plug, UserPlus, Users } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { client, failureMessage, type WorkspaceMember } from "@/lib/client";
import { CatalogPanel } from "./CatalogPanel";
import { useConfirm } from "./confirm-dialog";
import { IntegrationsPanel } from "./IntegrationsPanel";
import type { ApiKeyRecord } from "@/lib/types";

const ROLES = ["admin", "developer", "viewer", "consumer"] as const;

export function AccessSection({ workspaceId, projectId, environment }: { workspaceId: string | null; projectId: string | null; environment: string }) {
  const confirm = useConfirm();
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [keys, setKeys] = useState<ApiKeyRecord[]>([]);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<(typeof ROLES)[number]>("developer");
  const [keyName, setKeyName] = useState("");
  const [newKey, setNewKey] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setError("");
    if (workspaceId) {
      const result = await client.members.list(workspaceId);
      if (result.ok) setMembers(result.data);
      else setError(failureMessage(result.error));
    }
    if (projectId) {
      const result = await client.apiKeys.list(projectId);
      if (result.ok) setKeys(result.data);
      else setError(failureMessage(result.error));
    }
  }, [workspaceId, projectId]);

  useEffect(() => { void load(); }, [load]);

  const addMember = async (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceId) return;
    const result = await client.members.add(workspaceId, email.trim(), role);
    if (result.ok) { setEmail(""); void load(); }
    else setError(failureMessage(result.error));
  };

  const createKey = async (event: FormEvent) => {
    event.preventDefault();
    if (!projectId) return;
    const result = await client.apiKeys.create(projectId, keyName.trim() || "Default key");
    if (result.ok) {
      setNewKey(result.data.key ?? "");
      setKeyName("");
      void load();
    } else setError(failureMessage(result.error));
  };

  const revoke = async (id: string) => {
    if (!(await confirm({
      title: "Revoke this API key?",
      description: "Applications using this key will lose access immediately.",
      confirmLabel: "Revoke key",
      destructive: true,
    }))) return;
    await client.apiKeys.revoke(id);
    void load();
  };

  const rotate = async (id: string) => {
    if (!(await confirm({
      title: "Rotate this API key?",
      description: "The old key will stop working immediately. The new key is shown once.",
      confirmLabel: "Rotate key",
    }))) return;
    const result = await client.apiKeys.rotate(id);
    if (result.ok) setNewKey(result.data.key ?? "");
    void load();
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-1">
      {error ? <p className="text-sm text-destructive">{error}</p> : null}

      <Tabs defaultValue="members" className="flex min-h-0 flex-1 flex-col">
        <TabsList className="w-fit">
          <TabsTrigger value="members"><Users /> Members</TabsTrigger>
          <TabsTrigger value="keys"><KeyRound /> API keys</TabsTrigger>
          <TabsTrigger value="integrations"><Plug /> Integrations</TabsTrigger>
          <TabsTrigger value="catalog"><Boxes /> Catalog</TabsTrigger>
        </TabsList>

        <TabsContent value="members" className="mt-2 min-h-0 flex-1 overflow-auto">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base"><Users /> Team members</CardTitle>
              <CardDescription>Roles are enforced by the control plane.</CardDescription>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow><TableHead>Email</TableHead><TableHead>Role</TableHead></TableRow>
                </TableHeader>
                <TableBody>
                  {members.map((member, index) => (
                    <TableRow key={`${member.user_id}-${index}`}>
                      <TableCell>{member.email ?? member.user_id}</TableCell>
                      <TableCell><Badge variant="secondary">{member.role}</Badge></TableCell>
                    </TableRow>
                  ))}
                  {!members.length ? <TableRow><TableCell colSpan={2} className="text-muted-foreground">No members found.</TableCell></TableRow> : null}
                </TableBody>
              </Table>
              <form onSubmit={addMember} className="mt-3 grid gap-2 md:grid-cols-3">
                <div className="flex flex-col gap-1">
                  <Label htmlFor="member-email">Invite by email</Label>
                  <Input id="member-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="teammate@example.com" required />
                </div>
                <div className="flex flex-col gap-1">
                  <Label>Role</Label>
                  <Select value={role} onValueChange={(value) => setRole(value as (typeof ROLES)[number])}>
                    <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {ROLES.map((item) => <SelectItem key={item} value={item}>{item}</SelectItem>)}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex items-end">
                  <Button type="submit" disabled={!workspaceId} className="w-full"><UserPlus data-icon="inline-start" /> Invite</Button>
                </div>
              </form>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="keys" className="mt-2 flex min-h-0 flex-1 flex-col gap-3 overflow-auto">
          {newKey ? (
            <Card className="border-primary">
              <CardHeader className="pb-2"><CardTitle className="text-base">Copy this key now</CardTitle></CardHeader>
              <CardContent>
                <code className="block break-all rounded-md bg-muted p-3 text-sm">{newKey}</code>
                <p className="mt-2 text-xs text-muted-foreground">It will not be shown again.</p>
                <Button size="sm" variant="outline" className="mt-2" onClick={() => setNewKey("")}>Done</Button>
              </CardContent>
            </Card>
          ) : null}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base"><KeyRound /> API keys</CardTitle>
              <CardDescription>Keys are hashed at rest and shown only once.</CardDescription>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow><TableHead>Name</TableHead><TableHead>Prefix</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Actions</TableHead></TableRow>
                </TableHeader>
                <TableBody>
                  {keys.map((key) => (
                    <TableRow key={key.id}>
                      <TableCell>{key.name}</TableCell>
                      <TableCell><code>{key.prefix}…</code></TableCell>
                      <TableCell><Badge variant={key.revoked ? "destructive" : "secondary"}>{key.revoked ? "Revoked" : "Active"}</Badge></TableCell>
                      <TableCell className="flex justify-end gap-1">
                        <Button size="sm" variant="outline" onClick={() => void rotate(key.id)}>Rotate</Button>
                        <Button size="sm" variant="destructive" disabled={key.revoked} onClick={() => void revoke(key.id)}>Revoke</Button>
                      </TableCell>
                    </TableRow>
                  ))}
                  {!keys.length ? <TableRow><TableCell colSpan={4} className="text-muted-foreground">No API keys yet.</TableCell></TableRow> : null}
                </TableBody>
              </Table>
              <form onSubmit={createKey} className="mt-3 flex gap-2">
                <Input value={keyName} onChange={(e) => setKeyName(e.target.value)} placeholder="Key name" />
                <Button type="submit" disabled={!projectId}>Create key</Button>
              </form>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="integrations" className="mt-2 min-h-0 flex-1 overflow-auto">
          <IntegrationsPanel projectId={projectId} environment={environment} />
        </TabsContent>

        <TabsContent value="catalog" className="mt-2 min-h-0 flex-1 overflow-auto">
          <CatalogPanel projectId={projectId} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
