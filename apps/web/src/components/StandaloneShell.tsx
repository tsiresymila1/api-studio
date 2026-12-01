"use client";

import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Braces, Building2, FolderPlus, Settings2, UserRound, Workflow } from "lucide-react";

import { Button } from "@/components/ui/button";
import { client } from "@/lib/client";

const NAV = [
  { id: "workspaces", label: "Workspaces", icon: Building2, href: "/home" },
  { id: "projects", label: "Projects", icon: FolderPlus, href: "/home" },
  { id: "settings", label: "Settings", icon: Settings2, href: "/settings" },
  { id: "account", label: "Account", icon: UserRound, href: "/settings" },
  { id: "developer", label: "Developer portal", icon: Braces, href: "/developer" },
] as const;

export function StandaloneShell({
  active,
  title,
  children,
  actions,
}: {
  active: string;
  title: string;
  children: ReactNode;
  actions?: ReactNode;
}) {
  const router = useRouter();
  const session = client.auth.session();

  const signOut = async () => {
    await client.auth.logout();
    router.replace("/auth/login");
  };

  return (
    <main className="admin-shell admin-shell-full">
      <aside className="admin-sidebar">
        <div className="admin-brand">
          <span className="admin-brand-mark"><Workflow size={18} /></span>
          <span>API Studio</span>
        </div>
        <nav className="admin-nav" aria-label="Main navigation">
          {NAV.map((item) => (
            <button
              key={item.id}
              className={`admin-nav-item ${active === item.id ? "active" : ""}`}
              onClick={() => { window.location.href = item.href; }}
            >
              <item.icon /> {item.label}
            </button>
          ))}
        </nav>
        <div className="admin-sidebar-footer">
          <span className="status-dot" />
          <span className="min-w-0 flex-1 truncate">{session?.user.email ?? ""}</span>
          <Button size="xs" variant="ghost" onClick={() => void signOut()}>Sign out</Button>
        </div>
      </aside>
      <div className="admin-center">
        <header className="admin-topbar">
          <div className="admin-breadcrumb"><strong>{title}</strong></div>
          <div className="admin-top-actions">{actions}</div>
        </header>
        <div className="admin-content admin-scroll-area">{children}</div>
      </div>
    </main>
  );
}
