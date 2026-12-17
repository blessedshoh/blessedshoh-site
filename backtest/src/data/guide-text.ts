// The guide's own words. The library holds the steps (formula, maturities, hedge, delay) and
// the examples; the site holds only the prose about them, keyed by the same ids.

import { HEDGE_MIN_TENORS } from "../lib/state.ts";

export interface StepText {
  title: string;
  /** Short paragraphs, plain text. */
  text: string[];
}

/** One entry per tutorial step in the snapshot, no more and no fewer. */
export const tutorialText: Record<string, StepText> = {
  long: {
    title: "Always long",
    text: [
      "The simplest formula is the number 1. It has the same value for every maturity on every day.",
      "A positive value means long, so this is long every selected maturity, all the time. Each one gets the same share of the book. It is a baseline: a constant-size long position in each maturity, measured against cash.",
    ],
  },
  short: {
    title: "Always short",
    text: [
      "Put a minus sign in front: -1. A negative value means short.",
      "This is the mirror image of the last step. When one of the two made money, the other lost it, apart from costs. Together they show you how much of any result is just the market's direction.",
    ],
  },
  trend: {
    title: "A trend",
    text: [
      "delta(yield, 20) is today's yield minus the yield 20 days ago. It is positive when yields rose.",
      "The minus sign flips it. When yields fell, the value is positive and the formula goes long. When yields rose, it goes short. This bets that a move keeps going.",
    ],
  },
  revert: {
    title: "Mean reversion",
    text: [
      "ts_zscore(yield, 250) says how far today's yield is from its average of the last 250 days, counted in standard deviations.",
      "When the yield is high against its past year the value is positive, so the formula goes long. A long position gains when yields fall. This bets that a high yield drifts back down, and a low one back up.",
    ],
  },
  compare: {
    title: "Comparing maturities",
    text: [
      "rank(carry + rolldown) looks across the maturities on the same day. The maturity that earns the most from carry and roll-down gets the highest rank. The one that earns the least gets the lowest.",
      "Ranks run from 0 to 1 and never go below 0, so this formula never says short. It only says how much to hold of each maturity. Without a hedge, the book is long-only.",
    ],
  },
  hedge: {
    title: "Adding a hedge",
    text: [
      "The same formula, now with a parallel hedge. The hedge changes the sizes so that a parallel move of all the yields has no first-order effect on the book.",
      `That usually leaves some maturities long and others short. The book is now a bet on which maturities do better than the others, not on whether yields rise or fall. A hedge needs at least ${HEDGE_MIN_TENORS.parallel} maturities selected.`,
    ],
  },
  delay: {
    title: "Why delay matters",
    text: [
      "This is the trend formula again, with a delay of 0 instead of 1.",
      "With delay 1, the position the formula picks on one day is held from the next close. With delay 0, it is held from the very close the formula just read. You only know a close once the day is over, so delay 1 is the honest setting.",
      "Run both. If the result changes a lot, the idea depends on trading faster than you could.",
    ],
  },
};

export interface Mistake {
  id: string;
  title: string;
  text: string[];
  fix: string;
}

/** The three mistakes the guide warns about. */
export const mistakes: Mistake[] = [
  {
    id: "mistake-zero",
    title: "A formula that is almost always zero",
    text: [
      "A formula such as if(delta(yield, 5) > 1, 1, 0) only trades when the yield rises by more than a full percentage point in a week. That is rare, so the position is zero on nearly every day.",
      "Yields are in percent, so 1 means one percentage point, or 100 basis points. A rule that rarely trades has few days of real results, and its Sharpe ratio rests on those few days.",
    ],
    fix: "Look at the turnover, the average |DV01| and the P/L by year in the lab's results. A rule that rarely trades shows little turnover and years with no P/L. Scale the formula with ts_zscore or rank so that it has a value on most days.",
  },
  {
    id: "mistake-window",
    title: "A window longer than the data",
    text: [
      "A time operator needs its whole window before it has a value. ts_zscore(yield, 2000) needs 2,000 days of history, about eight years, before the first day it can use.",
      "If the window is longer than the history to the left of a day, the formula has no value there and cannot trade that day. A long window can eat the start of the data, or leave the in-sample period too short to learn anything from. The longest window the lab accepts is the limit in the reference.",
    ],
    fix: "Use the lookback column in the reference to see how many days a name needs, and keep windows well inside the history you test on.",
  },
  {
    id: "mistake-yield",
    title: "Forgetting that a high yield means a low price",
    text: [
      "A positive value means long the bond. A long position gains when yields fall, because the price rises as the yield falls.",
      "So a formula like delta(yield, 20) is positive when yields have risen, and the lab goes long into a rise in yields. That is usually the opposite of what was meant.",
    ],
    fix: "Ask which way you expect yields to move, then make the value positive when you expect them to fall and negative when you expect them to rise.",
  },
];
