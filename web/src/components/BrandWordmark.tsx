import { useId } from "react";

export function BrandWordmark({ className = "" }: { className?: string }) {
	const filterId = useId();
	return (
		<svg className={`brand-wordmark ${className}`.trim()} viewBox="384 254 1404 230"
			preserveAspectRatio="xMinYMid meet" role="img" aria-label="pi-harness" focusable="false">
			<defs>
				{/* The supplied artwork has a near-white matte. Remove it at render
				    time so all theme surfaces show through, keeping the RGB artwork. */}
				<filter id={filterId} colorInterpolationFilters="sRGB">
					<feColorMatrix type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  -5 -5 -5 0 11" />
				</filter>
			</defs>
			<image href="/brand-wordmark-color.png" width="2172" height="724" filter={`url(#${filterId})`} />
		</svg>
	);
}
