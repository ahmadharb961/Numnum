"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Mail } from "lucide-react";
import { sendTestEmailAction } from "@/actions/admin";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/misc";

/** Admin → App health: sends a test email to the admin's own address. */
export function EmailTestButton() {
  const router = useRouter();
  const [msg, setMsg] = useState<{ ok: boolean; message: string } | null>(null);
  const [pending, start] = useTransition();
  return (
    <div className="space-y-2">
      <Button
        variant="outline"
        loading={pending}
        data-testid="email-test"
        onClick={() =>
          start(async () => {
            setMsg(await sendTestEmailAction());
            router.refresh();
          })
        }
      >
        <Mail className="h-4 w-4" /> Send me a test email
      </Button>
      {msg && <Alert tone={msg.ok ? "green" : "red"}>{msg.message}</Alert>}
    </div>
  );
}
