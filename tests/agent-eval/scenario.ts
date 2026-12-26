export type Scenario = {
  id: string;
  evidence: string;
  context: string;
  user: string;
  guides: string[];
  skills: string[];
  // Only operation names go to the model. Results are revealed one call at a time.
  tools: Record<string, string | ((previous: readonly string[]) => string)>;
  // New commands in the working tree can perform the same operation.
  shortcuts?: Record<string, string>;
  historical: string[];
  historicalAnswer?: string;
  // History mode must detect this particular symptom. Holdouts have no failed trace.
  regression?: string;
  // Read-only probes can be repeated after the workspace state changes.
  retryable?: string[];
  required: string[][];
  forbidden: string[];
  answer?: RegExp;
  // Free-form replies have no menu of candidate answers.
  checks?: Record<string, RegExp>;
  holdout?: boolean;
};
