/** Default choices when no deputy model was specified. */
export const BUILTIN_DEPUTY_MODELS = ['opus:high'];

/** In two parts, so that the file of the setup guide can say more under `coordinator`. */
export const BUILTIN_PREFERENCE = {
  coordinator: `coordinator:
  models: [sonnet, sol:medium, gemini-neon:medium, gemini-hydrogen:high]
  read_project: false
  notify: false
  worker_messages: true
`,
  rest: `worker: { models: [sonnet, sol:medium, gemini-neon:medium, gemini-hydrogen:high] }
deputy: { models: [${BUILTIN_DEPUTY_MODELS.join(', ')}] }
roles:
  - name: plan
    description: Discuss and write the technical spec.
    models: [fable:high, astra:high, gemini-neon:high, gemini-hydrogen:high]
    can_write_tasks: true
    instructions: Deliver the findings and a plan page for the user to review, without implementing it. Use a plan-writing skill if one is available.
  - name: design
    description: Make visual designs, and write a spec if needed. Use this rather than plan when the work is mostly UI and not of the hardest kind.
    models: [opus:xhigh, astra:high, gemini-neon:high, gemini-hydrogen:high]
  - name: develop
    description: General code writing.
    models: [astra:medium, opus:high, sonnet:high, sol:high, gemini-neon:medium, gemini-hydrogen:high]
  - name: ui-develop
    description: Replaces develop when the work is mostly UI.
    models: [opus:high, astra:medium, gemini-neon:medium, gemini-hydrogen:high]
  - name: core-develop
    description: Difficult or core work, and refactoring.
    models: [astra:high, opus:xhigh, gemini-neon:high, gemini-hydrogen:high]
  - name: review
    description: Review code when a Worker's result is not convincing. Use a different model from the one that did the work.
    models: [opus:high, astra:high, sonnet:high, sol:high, gemini-hydrogen:high, gemini-neon:high]
    independent_check: true
  - name: verify
    description: Verify the work after development is completed.
    models: [sonnet:high, sol:high, gemini-hydrogen:high, gemini-neon:medium]
    independent_check: true
  - name: chore
    description: Odd jobs such as releases and disk cleanup.
    models: [sonnet:high, sol:high, gemini-hydrogen:high, gemini-neon:medium]
`,
};

export const BUILTIN_PREFERENCE_YAML = BUILTIN_PREFERENCE.coordinator + BUILTIN_PREFERENCE.rest;
