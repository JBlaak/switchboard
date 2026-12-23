/** How far a part of a 1440×900 scene is scaled to fit its box. */
import {useLayoutEffect, useState} from 'react';
import type {RefObject} from 'react';

export function useFit(box: RefObject<HTMLElement | null>, width: number, height: number): number {
    const [scale, setScale] = useState(1);
    useLayoutEffect(() => {
        const element = box.current;
        if (!element) return;
        const fit = (): void => {
            const rect = element.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) setScale(Math.min(rect.width / width, rect.height / height));
        };
        fit();
        const observer = new ResizeObserver(fit);
        observer.observe(element);
        return () => observer.disconnect();
    }, [box, width, height]);
    return scale;
}
