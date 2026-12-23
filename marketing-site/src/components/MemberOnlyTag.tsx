import { LockKeyhole } from "lucide-react";
import "./MemberOnlyTag.css";

type MemberOnlyTagProps = {
  className?: string;
};

export default function MemberOnlyTag({ className = "" }: MemberOnlyTagProps) {
  return (
    <span className={`member-only-tag ${className}`.trim()}>
      <LockKeyhole size={11} strokeWidth={2.5} aria-hidden="true" />
      <span>Members</span>
    </span>
  );
}
