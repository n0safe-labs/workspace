import Image, { type ImageProps } from 'next/image'
import React from 'react'

/**
 * Inline so the placeholder works without shipping an asset: the previous `require()` pointed at a file that
 * was never in this package, so a missing image rendered a broken path.
 */
const PLACEHOLDER_IMAGE =
    'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1" viewBox="0 0 1 1"><rect width="1" height="1" fill="%23e5e7eb"/></svg>'

type ImageOrPlaceholderProps = Omit<ImageProps, 'src' | 'alt'> & {
    src?: ImageProps['src'] | null
    alt?: ImageProps['alt'] | null
    placeholderSrc?: string
    render?: (props: ImageProps) => React.ReactNode
}

const ImageOrPlaceholder: React.FC<ImageOrPlaceholderProps> = ({
    src,
    alt,
    placeholderSrc = PLACEHOLDER_IMAGE,
    render,
    ...props
}) => {
    if (src) {
        return typeof render === 'function' ? (
            render({ src, alt: alt ?? 'image', ...props })
        ) : (
            <Image src={src} alt={alt ?? 'image'} {...props} />
        )
    }
    return <img src={placeholderSrc} alt={'Placeholder Image'} {...props} />
}

export default ImageOrPlaceholder
