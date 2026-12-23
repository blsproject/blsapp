// Header avatar. Lives apart from AccountDialog so the header does not load the account page code.
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { initials } from "@/lib/account";
import type { useAccountSync } from "@/lib/useAccountSync";

type Account = ReturnType<typeof useAccountSync>;

export function AccountAvatar({ account, className }: { account: Account; className?: string }): ReactNode {
  const m = account.member;
  return (
    <span
      className={cn(
        "relative flex shrink-0 items-center justify-center rounded-full bg-primary font-semibold text-white",
        className,
      )}
      aria-hidden
    >
      {m ? initials(m) : "?"}
      {m && account.status === "error" && (
        <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-amber-500 ring-2 ring-white" />
      )}
    </span>
  );
}
