# Process: {PROCESS_NAME}

> **ID:** {p-XXXXXX}
> **Version:** 1.0.0
> **Status:** active
> **Keywords:** {keyword1, keyword2}
> **Updated:** {DATE}

## Purpose

{What this process accomplishes and its role in the system.}

## Process Flow

```mermaid
graph TD
    START([Start: {trigger}])
    END([End: {outcome}])
    N1[[n-XXXXXX: NuggetName]]
    D1{"Condition (met)?"}
    START --> N1 --> D1
    D1 -->|"Yes (proceed)"| END
    D1 -->|No| END
```

## Components

| Type | ID | Name | Role |
|------|----|------|------|
| Nugget | {n-XXXXXX} | {Name} | {Role in process} |
| Sub-process | {p-XXXXXX} | {Name} | {When invoked} |
| Tool | {t-XXXXXX} | {Name} | {Purpose} |

## Data Flow

### Inputs

| Name | Type | Source |
|------|------|--------|
| {inputName} | {type} | {origin} |

### Outputs

| Name | Type | Destination |
|------|------|-------------|
| {outputName} | {type} | {where it goes} |

## Business Context

**Triggers:** {What initiates this process}

**Success Criteria:**
- {Criterion 1}

**Failure Modes:**

| Failure | Handling | Recovery |
|---------|----------|----------|
| {type} | {how handled} | {recovery} |

## Notes

{Additional context or constraints.}
