import { BookOpen } from "lucide-react";
import { EmptyState } from "../components/common/EmptyState";
import { PageHeader } from "../components/common/PageHeader";

export function VocabularyPage() {
  return (
    <div className="h-full overflow-y-auto">
      <PageHeader
        title="Vocabulary"
        description="Save useful English expressions from your movies."
      />
      <div className="px-8 pb-10">
        <EmptyState
          icon={<BookOpen size={22} />}
          title="Vocabulary is not available yet"
          description="This page is a placeholder for Milestone 1. Saving expressions, example sentences and review sessions are planned for a later milestone."
        />
      </div>
    </div>
  );
}
