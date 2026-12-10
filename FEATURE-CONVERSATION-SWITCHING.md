# Feature: Conversation Branch Switching via Version Ring

## Problem

When `stopOnEdit` is disabled and a user edits a message:
1. The edit creates a new message and shadows the old one
2. The old conversation continues running in the background
3. Users cannot easily view or compare the original conversation with the edited one

Currently, the version ring (`‹ 2/4 ›`) only shows different text versions of the edited message itself. Users want to switch between viewing the **entire conversation** as it was before the edit vs. after the edit.

## Desired Behavior

The version ring should switch between conversation branches:
- **Left (‹)**: View the original conversation (before edits)
- **Right (›)**: View the edited conversation (current state)
- This allows holding two conversations simultaneously in the same session

## Implementation Approach

### Option 1: Conversation Timeline View
- Version ring shows conversation state at different points in time
- Clicking left/right rewinds/fast-forwards the conversation to show different states
- Requires tracking conversation snapshots at each edit point

### Option 2: Branch Toggle
- Version ring acts as a toggle between "original" and "edited" conversation views
- Original view: unshadows the original messages, hides the edited ones
- Edited view: current behavior (shadowed messages hidden)
- Requires dynamic shadow/unshadow logic based on selected branch

### Option 3: Split View (Future)
- Show both conversations side-by-side
- More complex UI but allows direct comparison

## Recommended Approach: Option 2 (Branch Toggle)

This is the most practical for the current architecture:

1. **Track conversation branches**: When an edit occurs with `stopOnEdit=false`, record the branch point
2. **Modify version ring**: Change from message text versions to conversation branch versions
3. **Dynamic rendering**: Based on selected branch, adjust which messages are hidden/shown
4. **State management**: Store the currently viewed branch in the UI store

### Key Changes Needed

1. **`computeLineage` enhancement**: Track not just message versions but conversation branch points
2. **Version ring UI**: Update to show branch count instead of message version count
3. **Message rendering**: Modify the `hidden`/`shadowed` logic to respect the selected branch
4. **Host coordination**: Ensure the host can report which messages belong to which branch

### Challenges

- The session log is append-only and linear; branches are implicit through shadowing
- Need to efficiently determine which messages belong to which branch
- Must handle multiple sequential edits (branch chains)
- Performance: re-rendering the conversation on branch switch

## Next Steps

1. Clarify with user: Is this a toggle between two states, or a timeline through multiple states?
2. Design the data structure for tracking conversation branches
3. Implement the version ring changes
4. Modify the message rendering logic
5. Test with various edit scenarios
