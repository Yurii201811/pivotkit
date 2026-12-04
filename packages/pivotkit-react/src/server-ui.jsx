/*
 * What a report with a `server` shows when its rows do not come (the design of #621):
 *
 * - ServerMessage: in place of the whole report while it shows no rows (variant A). A mark, a
 *   heading that says what happened, a sentence that says what to do, at most one button, and a
 *   small line for IT support.
 * - ServerBanner: above the report while it shows rows already and reading them again failed
 *   (variant B). It says from when the rows shown are.
 * - SlowLine: over the waiting report's skeleton, after a few seconds (use-server-rows.js).
 * - While the request is read again (Try again, the automatic try after a busy answer), the message or
 *   banner stays and a line "Loading again…" takes the button's place (variant A of #1039). It takes
 *   the focus when the person chose Try again or the focus was in the message; when the read fails
 *   again, the focus goes back to Try again, and when rows come, to the table (useHandoff).
 *   server-report.jsx gives what it needs through RetryContext: `retrying` (use-server-rows.js), the
 *   place for the focus, and dom.js's activeIn from the first load, so this chunk does not import
 *   dom.js (a module both load would leave the first load's chunk, which makes the first load larger).
 *
 * The texts are server-labels.js's. Every colour is a --pk-* token (styles.css: .pk-server-*).
 */

import React, { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "./icons.jsx";
import { serverLabels, stateWords } from "./server-labels.js";

/** @typedef {{ icon: string, tone: "plain" | "accent" | "warn" }} Look  icon: the path of its mark */

/** The marks of the states: here, not in icons.jsx, so they load with this module. */
const MARK = Object.freeze({
    lock: "M7 11V8a5 5 0 0 1 10 0v3M6 11h12v9H6z",
    clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3 2",
    unplug: "M3 3l18 18M9.5 5.2A6 6 0 0 1 17.7 10H18a4 4 0 0 1 2.4 7.2M17 19H7a5 5 0 0 1-1.6-9.7",
    tooMuch: "M4 6h16M4 12h16M4 18h10M18 15v6M15 18h6"
});

/** The mark and the tone of each state. @type {Readonly<Record<string, Look>>} */
const LOOK = Object.freeze({
    refused: { icon: MARK.lock, tone: "plain" },
    linkRefused: { icon: MARK.lock, tone: "plain" },
    linkInvalid: { icon: MARK.lock, tone: "plain" },
    unfit: { icon: MARK.lock, tone: "plain" },
    signIn: { icon: MARK.clock, tone: "accent" },
    signInLarge: { icon: MARK.tooMuch, tone: "warn" },
    expired: { icon: MARK.clock, tone: "accent" },
    large: { icon: MARK.tooMuch, tone: "warn" },
    unreachable: { icon: MARK.unplug, tone: "plain" },
    busy: { icon: MARK.clock, tone: "plain" }
});

/**
 * @typedef {object} StateProps
 * @property {import("./server-rows.js").ServerFailure} failure
 * @property {any} labels  the report's labels
 * @property {string} locale
 * @property {() => void} onRetry
 * @property {number | null} [shownAt]
 */

/**
 * @typedef {object} Handoff  the report's place in the page, to find its table once the rows came
 * @property {Node} parent  the node that holds the report's root
 * @property {number} index  the root's place among its children
 */

/**
 * @typedef {object} Retrying  what server-report.jsx gives the states' parts
 * @property {boolean} retrying  the request is read again: "Loading again…" in place of the button
 * @property {{ current: Handoff | null } | undefined} handoffRef  where the rows that come take the focus
 * @property {(node: Node | null | undefined) => Element | null} activeIn  dom.js's, passed in by the first load
 */

/** @type {React.Context<Retrying>} */
export const RetryContext = createContext(/** @type {Retrying} */ ({ retrying: false, handoffRef: undefined, activeIn: () => null }));

/**
 * The whole seconds until `at` (ms since the epoch), counted down as each one passes; null without `at`.
 * @param {number | undefined} at
 * @returns {number | null}
 */
function useSecondsLeft(at) {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (at === undefined) {
            return undefined;
        }
        /** @type {ReturnType<typeof setTimeout>} */
        let tick;
        const step = () => {
            const t = Date.now();
            setNow(t);
            // the next tick when the next whole second is up
            tick = setTimeout(step, Math.max(0, at - t) % 1000 || 1000);
        };
        step();
        return () => clearTimeout(tick);
    }, [at]);
    return at === undefined ? null : Math.max(0, Math.ceil((at - now) / 1000));
}

/**
 * The focus while the request is read again: to "Loading again…" when the person chose Try again or
 * the focus was in the message, back to Try again (or the heading) when it failed again; where it
 * moved, `handoffRef` keeps the report's place, so the rows that come give it to the table.
 * @param {Retrying} retry
 */
function useRetryFocus({ retrying, handoffRef, activeIn }) {
    const boxRef = useRef(/** @type {HTMLDivElement | null} */ (null));
    const statusRef = useRef(/** @type {HTMLParagraphElement | null} */ (null));
    const backRef = useRef(/** @type {HTMLButtonElement | null} */ (null));
    const titleRef = useRef(/** @type {HTMLHeadingElement | null} */ (null));
    // the focus is in the message, or Try again was chosen (a click does not focus a button in
    // Safari): kept by the events, since the button that had the focus is gone when the line shows
    const insideRef = useRef(false);
    const movedRef = useRef(false);
    useLayoutEffect(() => {
        const box = boxRef.current;
        if (retrying && box && insideRef.current) {
            statusRef.current?.focus();
            movedRef.current = true;
            const root = box.closest(".pk-root");
            if (handoffRef && root?.parentNode) {
                handoffRef.current = { parent: root.parentNode, index: [...root.parentNode.childNodes].indexOf(root) };
            }
        } else if (!retrying && movedRef.current) {
            movedRef.current = false;
            if (handoffRef) {
                handoffRef.current = null;
            }
            // the line had it, and it went with the line: else the person moved it on meanwhile
            const active = box ? activeIn(box) : null;
            if (!active || active === box?.ownerDocument.body) {
                (backRef.current ?? titleRef.current)?.focus();
            }
        }
    }, [retrying, handoffRef, activeIn]);
    return {
        boxRef,
        statusRef,
        backRef,
        titleRef,
        chosen: () => {
            insideRef.current = true;
        },
        onFocus: () => {
            insideRef.current = true;
        },
        // the focus went elsewhere: to another element, or to nothing by a click beside the message
        // (a button taken out of the page loses it too, but is no longer in the page then)
        onBlur: (/** @type {React.FocusEvent} */ e) => {
            if (e.relatedTarget ? !e.currentTarget.contains(/** @type {Node} */ (e.relatedTarget)) : e.target.isConnected) {
                // neither a failure nor the rows take the focus back from where the person put it
                insideRef.current = false;
                movedRef.current = false;
                if (handoffRef) {
                    handoffRef.current = null;
                }
            }
        }
    };
}

/**
 * The rows came while the focus was on "Loading again…" (`handoffRef`, useRetryFocus): it goes to the
 * table's cell that takes the Tab, once the report has drawn it (a large data set takes a few frames).
 * server-report.jsx calls it with the rows' `dataKey`.
 * @param {string | undefined} dataKey
 * @param {{ current: Handoff | null }} handoffRef
 * @param {Retrying["activeIn"]} activeIn
 */
export function useHandoff(dataKey, handoffRef, activeIn) {
    useEffect(() => {
        const place = handoffRef.current;
        handoffRef.current = null;
        if (!place || dataKey === undefined) {
            return undefined;
        }
        let frame = 0;
        let left = 30;
        const look = () => {
            const root = place.parent.childNodes[place.index];
            const cell = root instanceof Element ? root.querySelector('[data-testid="pivot-table"] [tabindex="0"]') : null;
            // the focus is still nowhere (the message it was in went): else the person moved it on
            const active = activeIn(place.parent);
            const lost = !active || active === document.body;
            if (cell instanceof HTMLElement && lost) {
                cell.focus();
            } else if (!cell && --left > 0) {
                frame = requestAnimationFrame(look);
            }
        };
        look();
        return () => cancelAnimationFrame(frame);
    }, [dataKey, handoffRef, activeIn]);
}

/**
 * The words and the button of a state.
 * @param {StateProps & { compact?: boolean }} props
 */
function StateBody({ failure, labels, locale, onRetry, shownAt = null, compact = false }) {
    const t = serverLabels(labels);
    const retry = useContext(RetryContext);
    const { retrying } = retry;
    const { boxRef, statusRef, backRef, titleRef, chosen, onFocus, onBlur } = useRetryFocus(retry);
    const left = useSecondsLeft(retrying ? undefined : failure.retryAt);
    const w = stateWords(failure, t, { locale, lang: labels.lang, shownAt, left, retrying });
    const look = LOOK[failure.state] ?? LOOK.unreachable;
    const button =
        w.action === "reload" ? (
            <button type="button" className="pk-btn pk-primary" onClick={() => location.reload()} data-testid="server-reload">
                <Icon name="reset" />
                <span className="pk-btn-text">{t.expired.action}</span>
            </button>
        ) : retrying ? (
            <p className="pk-server-retrying" role="status" tabIndex={-1} ref={statusRef} data-testid="server-retrying">
                <span className="pk-server-spinner" aria-hidden="true" />
                {t.unreachable.retrying}
            </p>
        ) : w.action === "retry" ? (
            <button
                type="button"
                className={`pk-btn${compact ? "" : " pk-primary"}`}
                ref={backRef}
                onClick={() => {
                    chosen();
                    onRetry();
                }}
                data-testid="server-retry"
            >
                <Icon name="reset" />
                <span className="pk-btn-text">{t.unreachable.action}</span>
            </button>
        ) : null;
    return (
        <>
            <span className={`pk-server-mark pk-server-${look.tone}`} aria-hidden="true">
                <Icon d={look.icon} size={compact ? 18 : 26} />
            </span>
            <div className="pk-server-words" ref={boxRef} onFocus={onFocus} onBlur={onBlur}>
                <h2 className="pk-server-title" tabIndex={-1} ref={titleRef}>
                    {w.title}
                </h2>
                {w.said ? (
                    <>
                        <p className="pk-server-text" aria-hidden="true" data-testid="server-countdown">
                            {w.text}
                        </p>
                        <p className="pk-sr">{w.said}</p>
                    </>
                ) : w.text ? (
                    <p className="pk-server-text">{w.text}</p>
                ) : null}
                {button ? <div className="pk-empty-actions">{button}</div> : null}
                {w.support ? <p className="pk-server-support">{w.support}</p> : null}
            </div>
        </>
    );
}

/**
 * In place of the report: it shows no rows.
 * @param {StateProps} props
 */
export function ServerMessage(props) {
    return (
        <div className="pk-server-full" role="alert" data-testid="server-state" data-state={props.failure.state}>
            <div className="pk-empty">
                <StateBody {...props} />
            </div>
        </div>
    );
}

/**
 * Above the report: it shows rows from `shownAt`, and reading them again failed.
 * @param {StateProps} props
 */
export function ServerBanner(props) {
    const look = LOOK[props.failure.state] ?? LOOK.unreachable;
    return (
        <div className={`pk-server-banner pk-server-banner-${look.tone}`} role="alert" data-testid="server-banner" data-state={props.failure.state}>
            <StateBody {...props} compact />
        </div>
    );
}

/**
 * Over the skeleton, once loading takes a while.
 * @param {{ labels: any }} props
 */
export function SlowLine({ labels }) {
    const t = serverLabels(labels);
    return (
        <div className="pk-server-slow" data-testid="server-slow">
            <span className="pk-server-spinner" aria-hidden="true" />
            <span>
                <strong>{t.loading.title}</strong> {t.loading.text}
            </span>
        </div>
    );
}
