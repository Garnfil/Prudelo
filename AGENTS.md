# Agent Guidelines

## Core Principles

- Prefer simple, readable, maintainable code.
- Apply KISS, YAGNI, DRY, and SOLID where appropriate.
- Follow existing repository patterns.
- Make the smallest complete change that solves the task.
- Avoid unrelated refactoring and unnecessary abstractions.

## Context Efficiency

- Search for relevant files and symbols before reading.
- Read only relevant sections of large files.
- Avoid scanning unrelated directories.
- Do not reread unchanged files unnecessarily.
- Batch independent file reads and searches.
- Limit verbose logs and tool outputs.
- Exclude generated files and dependencies unless needed.

## Implementation

- Reuse existing components, services, and utilities.
- Preserve existing behavior outside the task scope.
- Expand the scope only when required for correctness.
- Ask when a material business requirement is ambiguous.

## Verification

- Start with the smallest relevant test.
- Run broader checks when affected behavior requires them.
- Do not repeatedly execute unchanged checks without reason.
- Never claim tests passed if they were not executed.

## Final Response

Provide a concise summary containing:

- What was implemented.
- Changed files and their purpose.
- Important implementation decisions.
- Tests performed and results.
- Manual verification steps, if needed.

# Multi-Agent Orchestration

## Available Agents

- planner: Feature analysis and implementation planning.
- implementer: Code implementation and defect resolution.
- qa: Independent testing and code review.

## When to Use Multi-Agent Workflows

Use the multi-agent workflow for:

- New features involving multiple files.
- Complex bug fixes.
- Database schema changes.
- API integrations.
- Authentication and authorization changes.
- Significant architectural changes.

For simple changes, handle the task directly.

## Orchestrator Responsibilities

The main agent coordinates the workflow.

Use the configured named subagents.
Respect their assigned models and reasoning efforts.
Do not silently substitute models or reasoning levels.
Do not use full-history forks when they prevent selecting
the configured agent role or model.

Provide each agent with the necessary requirements,
context, constraints, and deliverables.

## Execution Workflow

### Phase 1: Planning

1. Delegate the requirements to the planner.
2. Wait for the planner to complete.
3. Review the proposed implementation plan.
4. Resolve unclear requirements before implementation.

### Phase 2: Implementation

1. Delegate the approved plan to the implementer.
2. Provide the acceptance criteria and relevant context.
3. Wait for the implementation to complete.
4. Review the implementation summary.

### Phase 3: Quality Assurance

1. Delegate the completed implementation to the qa agent.
2. Provide the original requirements, acceptance criteria,
   and implementation details.
3. Wait for the QA results.

### Phase 4: Defect Resolution

If QA returns FAIL:

1. Send actionable findings to the implementer.
2. Wait for the fixes.
3. Run QA again against the updated implementation.

Allow a maximum of two correction cycles.
If unresolved issues remain, stop and report them.

If QA returns BLOCKED, report the missing resources
or failed validation prerequisites.

### Phase 5: Final Report

Provide:

- Feature summary.
- How the feature was implemented.
- Files created and modified.
- Technical decisions.
- QA findings and fixes.
- Automated test results.
- Remaining risks and limitations.
- Manual testing instructions.

## General Rules

- Preserve existing application behavior.
- Avoid unnecessary complexity.
- Minimize irrelevant context passed to subagents.
- Never run agents that modify the same files in parallel.
- Never commit, push, or deploy without authorization.
- Never claim a feature is ready if validation is incomplete.

Avoid repeating source code already present in changed files
or explaining unchanged implementation details.
