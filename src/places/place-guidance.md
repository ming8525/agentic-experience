---
name: place-guidance
description: How the place-map provider's capabilities are meant to be used — findPlaces, focusPlace, describeSelection and saveRoute. Read this before putting any of them in an app, or when deciding what an app's screens should say about the map.
---

# Using the map

The map is beside the generated screen, not in it. It draws its own pins from
its own state, and no component in any catalog renders it. Everything below
follows from that.

## The screen should not restate the map

`findPlaces` writes the pins as data because a screen has to be able to bind
*something* — not because the user needs to read a list of what they can already
see. An app over this provider is at its best when its screen says what the map
cannot: how the places compare, which is nearest, what the user has chosen so
far.

## `focusPlace` is a camera move

Its real product happened on the map; `/result/view` is only the summary of it.
Two consequences for an app that chooses it:

- It is a poor last step. A screen whose only outcome is "the camera moved" has
  nothing for the user to do next. Pair it with something that does.
- Its `centerLabel` and `focusedPlaceName` are there so a screen can confirm
  the move in words. They are not a substitute for looking at the map.

## The selection is the user's, not the app's

A pin click is not an action any surface emits, and nothing in this provider's
capability list can set the selection. `describeSelection` only *reads* it. So
an app may move the camera for the user and may describe what they picked, but
it cannot pick for them — and an app whose intent promises to "choose the best
one" is promising something this provider will not do.

It also means `describeSelection` is refused until the user has clicked a pin.
That is normal, not a missing capability: an app that includes it should have
something else to show first.

## `saveRoute` is recomputed

The stops and the total are recalculated from the map's own records, and the
submitted copy is ignored. An app does not need to — and should not try to —
compute a total for the user to confirm; it should show the ticked stops and let
the provider answer with the real route.

Only pins currently on the map can be saved, so `saveRoute` needs `findPlaces`
in the same app.
