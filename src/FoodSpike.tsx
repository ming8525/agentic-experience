/**
 * The food-ordering walkthrough.
 *
 * Two modes over one Host and one scope. The hand-written turns are the
 * reference: they define what a correct surface looks like for each step. The
 * generated mode asks a model for the same surface from the same scope, and
 * everything downstream — catalog validation, the app's own rules, the Host —
 * is identical, so a difference in outcome is a difference in the prompt.
 *
 * All of that is now `useAppRunner`, shared with the place finder and with
 * whatever the builder produces. What is left here is the only part that is
 * actually about ordering food: which capability starts the conversation, and
 * with what argument.
 */

import { useCallback, useEffect } from "react";

import { AppRunnerView, useAppRunner, type FallbackTurns } from "./AppRunner.js";
import type { ConnectionSettings } from "./agent/dialogue-safety.js";
import { createHostForScope } from "./providers.js";
import { FOOD_SCOPE } from "./scope/food-scope.js";
import {
  FOOD_SURFACE_ID,
  turnMenu,
  turnOrderConfirmed,
  turnRestaurantList,
} from "./turns/food-turns.js";

const FALLBACK_TURNS: FallbackTurns = {
  searchRestaurants: turnRestaurantList,
  getMenu: turnMenu,
  createOrder: turnOrderConfirmed,
};

export interface FoodSpikeProps {
  /** Null until the user has logged in; the hand-written turns run regardless. */
  readonly readConnection: () => ConnectionSettings | null;
  readonly connectionReady: boolean;
}

export function FoodSpike({ readConnection, connectionReady }: FoodSpikeProps) {
  const runner = useAppRunner({
    scope: FOOD_SCOPE,
    surfaceId: FOOD_SURFACE_ID,
    createApp: useCallback(() => createHostForScope(FOOD_SCOPE), []),
    fallbackTurns: FALLBACK_TURNS,
    readConnection,
    connectionReady,
  });

  const restart = useCallback(() => {
    runner.restart();
    runner.run("searchRestaurants", { query: "Sichuan" }, {
      userIntent: "Find Sichuan places nearby",
    });
  }, [runner]);

  useEffect(() => {
    restart();
    // Only on mount; `restart` is also the button handler and changes with mode.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <AppRunnerView
      runner={runner}
      title="Food-ordering walkthrough"
      onRestart={restart}
      surfaceTestId="surface"
      logTestId="log"
    />
  );
}
