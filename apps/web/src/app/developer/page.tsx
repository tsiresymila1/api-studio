"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { StandaloneShell } from "@/components/StandaloneShell";
import { DeveloperPortal } from "@/components/DeveloperPortal";
import { client } from "@/lib/client";

export default function DeveloperPage() {
  const router = useRouter();

  useEffect(() => {
    if (!client.auth.session()) router.replace("/auth/login");
  }, [router]);

  return (
    <StandaloneShell active="developer" title="Developer portal">
      <div className="m-4 max-w-4xl">
        <DeveloperPortal />
      </div>
    </StandaloneShell>
  );
}
