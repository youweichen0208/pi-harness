import { useId } from "react";
import { piBlocks } from "../pi-blocks";
import { BrandWordmark } from "./BrandWordmark";
import { WelcomeMotto } from "./WelcomeMotto";

/** Four columns make the Pi mark. The temporary fifth row clears on landing. */
function WelcomeBlocks() {
	const tile = useId();
	const block = (x: number, y: number) => <use key={y * 4 + x} href={`#${tile}`} x={x} y={y} />;
	return (
		<svg className="welcome-blocks" viewBox="0 0 4 4" aria-hidden="true" focusable="false">
			<defs>
				<g id={tile}>
					<rect width="1" height="1" fill="currentColor" />
					<path d="M0 0H1L.9 .1H.1V.9L0 1Z" fill="var(--wordmark-highlight)" fillOpacity=".28" />
					<path d="M1 0V1H0L.1 .9H.9V.1Z" fill="var(--shadow-color)" fillOpacity=".2" />
				</g>
			</defs>
			<g className="welcome-stack">
				<g className="welcome-piece welcome-base">
					<g className="welcome-clear">{block(-1, 4)}{block(0, 4)}{block(1, 4)}{block(2, 4)}</g>
				</g>
				<g className="welcome-piece welcome-blue">
					{piBlocks.blue.map(([x, y]) => block(x, y))}
				</g>
				<g className="welcome-piece welcome-coral">
					{piBlocks.coral.map(([x, y]) => block(x, y))}
				</g>
				<g className="welcome-piece welcome-gold">
					{piBlocks.gold.map(([x, y]) => block(x, y))}
					<g className="welcome-clear">{block(3, 4)}{block(4, 4)}</g>
				</g>
			</g>
		</svg>
	);
}

export function ChatWelcome() {
	return (
		<div className="empty-state">
			<div className="empty-logo-wrap">
				<div className="welcome-lockup">
					<BrandWordmark />
					<WelcomeBlocks />
				</div>
			</div>
			<WelcomeMotto />
		</div>
	);
}
