import React from 'react'

type VideoProps = React.DetailedHTMLProps<
    React.VideoHTMLAttributes<HTMLVideoElement>,
    HTMLVideoElement
>

type VideoOrPlaceholderProps = Omit<VideoProps, 'src'> & {
    src?: VideoProps['src'] | null
    alt?: string | null
    /**
     * Source used when `src` is absent. There is no default: the package does not ship a video asset, and the
     * previous `require()` pointed at a file that was never here. Pass the product's own placeholder.
     */
    placeholderSrc?: string
}

const VideoOrPlaceholder: React.FC<VideoOrPlaceholderProps> = ({
    src,
    alt,
    placeholderSrc,
    children,
    ...props
}) => {
    const source = src ?? placeholderSrc
    return (
        <video src={source} {...props}>
            {children}
            {src ? (alt ?? 'video') : alt}
        </video>
    )
}

export default VideoOrPlaceholder
