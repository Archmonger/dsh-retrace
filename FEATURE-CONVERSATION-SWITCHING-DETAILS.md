# Conversation Branch Switching - Implementation Details

## User Requirement
Option 2: Branch Toggle with concurrent branch execution when `stopOnEdit=false`

## Understanding the Request

When `stopOnEdit=false` and a user edits a message:
1. The edit creates a new message and shadows the original
2. The ongoing turn (if any) continues running on the original message
3. The user wants to:
   - View the original conversation (with the ongoing turn)
   - View the edited conversation (the new branch)
   - Switch between these views using the version ring
   - Both branches can have "activity" (ongoing turns, new messages)

## Current Architecture

### Session Log Structure
- Append-only linear log
- Events have sequence numbers (seq)
- Edits create "recall-marker" events that shadow old messages
- Shadowed messages are hidden via CSS in the UI

### Current Version Ring
- Shows different text versions of the edited message itself
- Uses `versionIndex` in UI state
- Only affects which text variant is displayed for that one message

### Current Shadowing
- `useShadowed` hook determines if a message is shadowed
- Shadowed messages return `null` from render (line 2580: `if (hidden || shadowed || subagentView) return null`)
- CSS rules hide messages via `data-chat-anchor-key` selectors

## Implementation Plan

### Phase 1: Track Conversation Branches

1. **Branch Detection**: Identify when an edit creates a new branch
   - An edit with `stopOnEdit=false` creates a branch point
   - The original message + its reply = Branch A
   - The edited message + any new replies = Branch B

2. **Branch Metadata**: Store branch information
   ```javascript
   {
     branchId: 'branch-0',
     rootSeq: 123,        // seq of the original message
     editSeq: 124,        // seq of the edit marker
     editedSeq: 125,      // seq of the new message
     status: 'active' | 'shadowed'
   }
   ```

3. **Branch Tracking**: Maintain a map of branches for each session
   - Store in a new UI state or a dedicated branch store
   - Update when edits occur

### Phase 2: Modify Version Ring

1. **Branch Count**: Show number of branches instead of message versions
   - `‹ 1/2 ›` means "branch 1 of 2"
   - Not "version 1 of 2"

2. **Branch Navigation**: Clicking left/right switches branches
   - Update `currentBranch` in UI state
   - Trigger re-render of the conversation

3. **Visual Feedback**: Show which branch is active
   - Highlight the version ring differently for each branch
   - Maybe show branch labels or icons

### Phase 3: Dynamic Message Rendering

1. **Branch Filtering**: Modify the message rendering logic
   - When viewing Branch A: show original messages, hide edited ones
   - When viewing Branch B: show edited messages, hide original ones

2. **Ongoing Turn Handling**: 
   - If an ongoing turn is associated with Branch A, it should be visible when viewing Branch A
   - If viewing Branch B, the ongoing turn from Branch A should be hidden (but still running)

3. **New Messages**: 
   - Messages sent in Branch B should only appear when viewing Branch B
   - Messages sent in Branch A should only appear when viewing Branch A

### Phase 4: Concurrent Execution Support

1. **Branch Association**: Track which branch each message/turn belongs to
   - Original messages belong to Branch A
   - Edited messages and their replies belong to Branch B
   - New messages in the edited conversation belong to Branch B

2. **Activity Indicators**: Show which branches have ongoing activity
   - Branch A might have an ongoing turn
   - Branch B might be idle or have its own turn

3. **Branch Switching During Active Turns**:
   - Switching branches should not stop any turns
   - Both branches continue running independently
   - UI just changes which branch is visible

## Technical Challenges

### 1. Determining Branch Membership
- Need to track which messages belong to which branch
- Use recall markers to identify branch points
- Messages after a recall marker (but not shadowed) belong to the new branch

### 2. Ongoing Turn Association
- Turns are associated with a specific user message
- Need to map turns to branches
- An ongoing turn on the original message = Branch A activity
- A new turn on the edited message = Branch B activity

### 3. Performance
- Re-rendering the entire conversation on branch switch
- Need efficient filtering and rendering
- Consider virtual scrolling for large conversations

### 4. State Management
- Where to store branch state?
- Per-session or per-message?
- How to persist across page reloads?

## Revised Approach: Simpler Implementation

Given the complexity, let's start with a simpler version:

### MVP: View-Only Branch Switching

1. **Branch Detection**: Identify branch points from recall markers
2. **Version Ring**: Show branch count (not message versions)
3. **Rendering**: 
   - Branch A: Show original messages (unshadow them)
   - Branch B: Show edited messages (current behavior)
4. **No Concurrent Execution**: Just viewing, not actual parallel execution

### Rationale
- The session log is linear; we can't truly have parallel branches
- But we CAN show different views of the same log
- "Concurrent execution" might just mean "the original turn is still running" which is already the case when `stopOnEdit=false`

## Next Steps

1. Clarify with user: Does "concurrent execution" mean:
   - The agent should work on both branches simultaneously? (Major host change)
   - Or just that both branches can have activity and we can view them? (UI change)

2. If UI-only: Implement the MVP version
3. If full concurrent execution: This requires host-side changes and is much more complex
