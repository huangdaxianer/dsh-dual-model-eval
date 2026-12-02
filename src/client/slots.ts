import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ModelDirectoryState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { ComparisonChoice, ComparisonSelectionState } from './selection-runtime.ts'

export interface ComparisonMenuInjected {
  readonly maxModels: number
  readonly directory: SnapshotStore<ModelDirectoryState>
  readonly comparison: SnapshotStore<ComparisonSelectionState>
  readonly load: () => void
  readonly setEnabled: (enabled: boolean) => void
  readonly toggleChoice: (choice: ComparisonChoice) => void
}
