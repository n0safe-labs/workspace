import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import VideoOrPlaceholder from '../../../../src/components/atomics/atoms/VideoOrPlaceholder'

describe('VideoOrPlaceholder Component', () => {
    it('should render video with src when src is provided', () => {
        render(
            <VideoOrPlaceholder
                src="/test-video.mp4"
                alt="Test video"
                controls
            />
        )

        const video = document.querySelector('video')
        expect(video).toBeInTheDocument()
        expect(video).toHaveAttribute('src', '/test-video.mp4')
        expect(video).toHaveAttribute('controls')
        expect(video).toHaveTextContent('Test video')
    })

    it('should render the given placeholder when src is null', () => {
        render(
            <VideoOrPlaceholder
                src={null}
                alt="Placeholder video"
                placeholderSrc="/placeholder.mp4"
            />
        )

        const video = document.querySelector('video')
        expect(video).toBeInTheDocument()
        expect(video).toHaveAttribute('src', '/placeholder.mp4')
        expect(video).toHaveTextContent('Placeholder video')
    })

    it('should render no source when neither src nor placeholderSrc is given', () => {
        render(<VideoOrPlaceholder />)

        const video = document.querySelector('video')
        expect(video).toBeInTheDocument()
        expect(video).not.toHaveAttribute('src')
    })

    it('should render with children', () => {
        render(
            <VideoOrPlaceholder src="/test-video.mp4">
                <track kind="captions" src="/captions.vtt" />
            </VideoOrPlaceholder>
        )

        const video = document.querySelector('video')
        const track = video?.querySelector('track')
        expect(track).toBeInTheDocument()
        expect(track).toHaveAttribute('kind', 'captions')
        expect(track).toHaveAttribute('src', '/captions.vtt')
    })

    it('should pass through video attributes', () => {
        render(
            <VideoOrPlaceholder
                src="/test-video.mp4"
                controls
                autoPlay
                muted
                loop
                className="test-class"
            />
        )

        const video = document.querySelector('video')
        expect(video).toHaveAttribute('controls')
        expect(video).toHaveAttribute('autoplay')
        expect(video).toHaveProperty('muted', true)
        expect(video).toHaveAttribute('loop')
        expect(video).toHaveClass('test-class')
    })

    it('should handle both children and alt text', () => {
        render(
            <VideoOrPlaceholder src="/test-video.mp4" alt="Video description">
                <track kind="captions" src="/captions.vtt" />
            </VideoOrPlaceholder>
        )

        const video = document.querySelector('video')
        const track = video?.querySelector('track')

        expect(track).toBeInTheDocument()
        expect(video).toHaveTextContent('Video description')
    })

    it('should render placeholder with alt text when src is null', () => {
        render(
            <VideoOrPlaceholder
                src={null}
                alt="Custom alt text"
                placeholderSrc="/placeholder.mp4"
            />
        )

        const video = document.querySelector('video')
        expect(video).toHaveAttribute('src', '/placeholder.mp4')
        expect(video).toHaveTextContent('Custom alt text')
    })

    it('should work without alt text', () => {
        render(<VideoOrPlaceholder src="/test-video.mp4" />)

        const video = document.querySelector('video')
        expect(video).toBeInTheDocument()
        expect(video).toHaveAttribute('src', '/test-video.mp4')
    })
})
