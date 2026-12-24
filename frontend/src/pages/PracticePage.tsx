import { Mic } from "lucide-react";
import { EmptyState } from "../components/common/EmptyState";
import { PageHeader } from "../components/common/PageHeader";

export function PracticePage() {
  return (
    <div className="h-full overflow-y-auto">
      <PageHeader
        title="Practice"
        description="Sentence-by-sentence shadowing practice."
      />
      <div className="px-8 pb-10">
        <EmptyState
          icon={<Mic size={22} />}
          title="Shadowing practice is not available yet"
          description="This page is a placeholder for Milestone 1. Planned for a later milestone: click a subtitle sentence to replay it, loop single sentences, slow playback down, record your voice and compare it with the original delivery."
        />
      </div>
    </div>
  );
}
