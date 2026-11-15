'use client'

import { X } from 'lucide-react'
import {
    Settings,
    Undo2,
    EyeOff,
    CheckSquare,
    MoveHorizontal,
} from 'lucide-react'
import { useEffect, useState, useRef } from 'react'

import { CalendarDatePicker } from '@n0safe-labs/ui/components/calendar-date-picker'
import { DataTableExport } from '@n0safe-labs/ui/components/data-table/data-export'
import type { SubRowsConfig } from '@n0safe-labs/ui/components/data-table/data-table'
import { formatDate } from '@n0safe-labs/ui/components/data-table/utils/date-format'
import { resetUrlState } from '@n0safe-labs/ui/components/data-table/utils/deep-utils'
import { parseDateFromUrl } from '@n0safe-labs/ui/components/data-table/utils/url-state'
import type {
    DataTransformFunction,
    ExportableData,
} from '@n0safe-labs/ui/components/data-table/utils/export-utils'
import type { TableConfig } from '@n0safe-labs/ui/components/data-table/utils/table-config'

interface DateBounds {
    from: Date | undefined
    to: Date | undefined
}

/** The URL/parent date strings as dates. Pure, so it can run during render. */
function toDateRange(range: {
    from_date?: string
    to_date?: string
}): DateBounds {
    return {
        from: range.from_date ? parseDateFromUrl(range.from_date) : undefined,
        to: range.to_date ? parseDateFromUrl(range.to_date) : undefined,
    }
}

function sameDates(a: DateBounds, b: DateBounds): boolean {
    return (
        a.from?.getTime() === b.from?.getTime() &&
        a.to?.getTime() === b.to?.getTime()
    )
}
import { DataTableViewOptions } from '@n0safe-labs/ui/components/data-table/view-options'
import { Button } from '@n0safe-labs/ui/components/shadcn/button'
import { Input } from '@n0safe-labs/ui/components/shadcn/input'
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from '@n0safe-labs/ui/components/shadcn/popover'

import type { Table } from '@tanstack/react-table'

// Helper functions for component sizing
const getInputSizeClass = (size: 'sm' | 'default' | 'lg') => {
    switch (size) {
        case 'sm':
            return 'h-8'
        case 'lg':
            return 'h-11'
        default:
            return ''
    }
}

const getButtonSizeClass = (size: 'sm' | 'default' | 'lg', isIcon = false) => {
    if (isIcon) {
        switch (size) {
            case 'sm':
                return 'h-8 w-8'
            case 'lg':
                return 'h-11 w-11'
            default:
                return ''
        }
    }
    switch (size) {
        case 'sm':
            return 'h-8 px-3'
        case 'lg':
            return 'h-11 px-5'
        default:
            return ''
    }
}

interface DataTableToolbarProps<TData extends ExportableData> {
    table: Table<TData>
    search: string
    dateRange: { from_date: string; to_date: string }
    setSearch: (value: string | ((prev: string) => string)) => void
    setDateRange: (
        value:
            | { from_date: string; to_date: string }
            | ((prev: { from_date: string; to_date: string }) => {
                  from_date: string
                  to_date: string
              })
    ) => void
    totalSelectedItems?: number
    deleteSelection?: () => void
    getSelectedItems?: () => Promise<TData[]>
    getAllItems?: () => TData[]
    config: TableConfig
    resetColumnSizing?: () => void
    resetColumnOrder?: () => void
    entityName?: string
    columnMapping?: Record<string, string>
    columnWidths?: { wch: number }[]
    headers?: string[]
    transformFunction?: DataTransformFunction<TData>
    customToolbarComponent?: React.ReactNode
    // Subrow props
    subRowsConfig?: SubRowsConfig<TData>
    getSelectedParentsAndSubrows?: () => {
        parents: TData[]
        subrows: { parentId: string | number; subrow: TData }[]
        parentIds: (string | number)[]
        subrowIds: (string | number)[]
    }
    getSelectedParentRows?: () => Promise<TData[]>
    getSelectedSubRows?: () => Promise<TData[]>
    totalParentCount?: number
    totalSubrowCount?: number
    enableCsv?: boolean
    enableExcel?: boolean
    subRowExportConfig?: {
        entityName: string
        columnMapping: Record<string, string>
        columnWidths: { wch: number }[]
        headers: string[]
        transformFunction?: DataTransformFunction<TData>
    }
}

export function DataTableToolbar<TData extends ExportableData>({
    table,
    search,
    dateRange,
    setSearch,
    setDateRange,
    totalSelectedItems = 0,
    deleteSelection,
    getSelectedItems,
    getAllItems,
    config,
    resetColumnSizing,
    resetColumnOrder,
    entityName = 'items',
    columnMapping,
    columnWidths,
    headers,
    transformFunction,
    customToolbarComponent,
    subRowsConfig,
    getSelectedParentsAndSubrows,
    getSelectedParentRows,
    getSelectedSubRows,
    totalParentCount: totalParentCountProp,
    totalSubrowCount: totalSubrowCountProp,
    enableCsv = true,
    enableExcel = true,
    subRowExportConfig,
}: DataTableToolbarProps<TData>) {
    const tableFiltered = table.getState().columnFilters.length > 0

    // Calculate parent and subrow selections
    const { parents = [], subrows = [] } =
        subRowsConfig?.enabled && getSelectedParentsAndSubrows
            ? getSelectedParentsAndSubrows()
            : { parents: [], subrows: [] }

    // Use prop counts if available (cross-page), otherwise use current page counts
    const parentCount = totalParentCountProp ?? parents.length
    const subrowCount = totalSubrowCountProp ?? subrows.length

    // Local (debounced) search input. The source of truth is the parent `search`, or the table's global
    // filter when the parent does not drive it. Adjusting state during render is React's documented
    // alternative to a sync effect: one commit instead of two, and no cascading render.
    const tableSearch = (table.getState().globalFilter as string) || ''
    const externalSearch = search || tableSearch
    const [localSearch, setLocalSearch] = useState(externalSearch)
    const [syncedSearch, setSyncedSearch] = useState(externalSearch)
    if (externalSearch !== syncedSearch) {
        setSyncedSearch(externalSearch)
        setLocalSearch(externalSearch)
    }

    // Dates from the URL/parent state. `dates` is the local copy the picker edits; `syncedDates` is what the
    // outside said last, so an external change is detected during render instead of in an effect.
    const initialDates = toDateRange(dateRange)
    const [dates, setDates] = useState(initialDates)
    const [syncedDates, setSyncedDates] = useState(initialDates)
    const [datesModified, setDatesModified] = useState(
        !!initialDates.from || !!initialDates.to
    )

    if (!sameDates(initialDates, syncedDates)) {
        setSyncedDates(initialDates)
        setDates(initialDates)
        setDatesModified(!!initialDates.from || !!initialDates.to)
    }

    // Determine if any filters are active
    const isFiltered = tableFiltered || !!localSearch || datesModified

    // Create a ref to store the debounce timer
    const searchDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
        null
    )

    // Cleanup timers when component unmounts
    useEffect(() => {
        return () => {
            // Clear debounce timer
            if (searchDebounceTimerRef.current) {
                clearTimeout(searchDebounceTimerRef.current)
            }
        }
    }, [])

    // Handle search with improved debounce to prevent character loss
    const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const value = e.target.value

        setLocalSearch(value)

        // Clear any existing timer to prevent race conditions
        if (searchDebounceTimerRef.current) {
            clearTimeout(searchDebounceTimerRef.current)
        }

        // Set a new debounce timer to update the actual search state
        searchDebounceTimerRef.current = setTimeout(() => {
            // Trim whitespace before sending to backend API
            const trimmedValue = value.trim()
            // Our own echo: keep the untrimmed text in the input, do not treat the round trip as external.
            setSyncedSearch(trimmedValue)
            setSearch(trimmedValue)
            searchDebounceTimerRef.current = null
        }, 500)
    }

    // Handle date selection for filtering
    const handleDateSelect = ({ from, to }: { from: Date; to: Date }) => {
        if (sameDates({ from, to }, dates)) return

        setDates({ from, to })
        // Record the echo, so the render-time sync above does not treat our own change as external.
        setSyncedDates({ from, to })
        setDatesModified(true)

        setDateRange({
            from_date: formatDate(from),
            to_date: formatDate(to),
        })
    }

    // Reset all filters and URL state
    const handleResetFilters = () => {
        // Reset table filters
        table.resetColumnFilters()

        // Cancel any in-flight debounced search update so reset can't be overridden later.
        if (searchDebounceTimerRef.current) {
            clearTimeout(searchDebounceTimerRef.current)
            searchDebounceTimerRef.current = null
        }
        // Reset search
        setLocalSearch('')
        setSyncedSearch('')
        setSearch('')

        // Reset dates to undefined (no filter)
        setDates({ from: undefined, to: undefined })
        setSyncedDates({ from: undefined, to: undefined })
        setDatesModified(false)
        setDateRange({
            from_date: '',
            to_date: '',
        })

        // Reset URL state by removing all query parameters, but only if URL state is enabled
        if (config.enableUrlState) {
            resetUrlState()
        }
    }

    // Get selected items data for export - this is now just for the UI indication
    // The actual data fetching happens in the export component
    const selectedItems =
        totalSelectedItems > 0 ? new Array(totalSelectedItems).fill({}) : []

    // Get all available items data for export
    const allItems = getAllItems ? getAllItems() : []

    return (
        <div className="flex flex-wrap items-center justify-between">
            <div className="flex flex-1 flex-wrap items-center gap-2">
                {config.enableSearch && (
                    <Input
                        placeholder={
                            config.searchPlaceholder ??
                            `Search ${entityName}...`
                        }
                        value={localSearch}
                        onChange={handleSearchChange}
                        className={`w-[150px] lg:w-[250px] ${getInputSizeClass(config.size)}`}
                    />
                )}

                {config.enableDateFilter && (
                    <div className="flex items-center">
                        <CalendarDatePicker
                            date={{
                                from: dates.from,
                                to: dates.to,
                            }}
                            onDateSelect={handleDateSelect}
                            className={`w-fit cursor-pointer ${getInputSizeClass(config.size)}`}
                            variant="outline"
                        />
                    </div>
                )}

                {isFiltered && (
                    <Button
                        variant="ghost"
                        onClick={handleResetFilters}
                        className={getButtonSizeClass(config.size)}
                    >
                        Reset
                        <X className="ml-2 h-4 w-4" />
                    </Button>
                )}
            </div>

            <div className="flex items-center gap-2">
                {customToolbarComponent}

                {config.enableExport && (
                    <DataTableExport
                        table={table}
                        data={allItems}
                        selectedData={selectedItems}
                        getSelectedItems={getSelectedItems}
                        entityName={entityName}
                        columnMapping={columnMapping}
                        columnWidths={columnWidths}
                        headers={headers}
                        transformFunction={transformFunction}
                        size={config.size}
                        config={config}
                        // Subrow props
                        subRowsConfig={subRowsConfig}
                        getSelectedParentRows={getSelectedParentRows}
                        getSelectedSubRows={getSelectedSubRows}
                        parentCount={parentCount}
                        subrowCount={subrowCount}
                        enableCsv={enableCsv}
                        enableExcel={enableExcel}
                        subRowExportConfig={subRowExportConfig}
                    />
                )}

                {config.enableColumnVisibility && (
                    <DataTableViewOptions
                        table={table}
                        columnMapping={columnMapping}
                        size={config.size}
                    />
                )}

                <Popover>
                    <PopoverTrigger asChild>
                        <Button
                            variant="outline"
                            size="icon"
                            className={getButtonSizeClass(config.size, true)}
                            title="Table Settings"
                        >
                            <Settings className="h-4 w-4" />
                            <span className="sr-only">Open table settings</span>
                        </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-60" align="end">
                        <div className="grid gap-4">
                            <div className="space-y-2">
                                <h4 className="leading-none font-medium">
                                    Table Settings
                                </h4>
                            </div>

                            <div className="grid gap-2">
                                {config.enableColumnResizing &&
                                    resetColumnSizing && (
                                        <Button
                                            variant="outline"
                                            size={config.size}
                                            className="justify-start"
                                            onClick={(e) => {
                                                e.preventDefault()
                                                resetColumnSizing()
                                            }}
                                        >
                                            <Undo2 className="mr-2 h-4 w-4" />
                                            Reset Column Sizes
                                        </Button>
                                    )}

                                {resetColumnOrder && (
                                    <Button
                                        variant="outline"
                                        size={config.size}
                                        className="justify-start"
                                        onClick={(e) => {
                                            e.preventDefault()
                                            resetColumnOrder()
                                        }}
                                    >
                                        <MoveHorizontal className="mr-2 h-4 w-4" />
                                        Reset Column Order
                                    </Button>
                                )}

                                {config.enableRowSelection && (
                                    <Button
                                        variant="outline"
                                        size={config.size}
                                        className="justify-start"
                                        onClick={(e) => {
                                            e.preventDefault()
                                            table.resetRowSelection()
                                            // Also call the parent component's deleteSelection function if available
                                            if (deleteSelection) {
                                                deleteSelection()
                                            }
                                        }}
                                    >
                                        <CheckSquare className="mr-2 h-4 w-4" />
                                        Clear Selection
                                    </Button>
                                )}

                                {!table.getIsAllColumnsVisible() && (
                                    <Button
                                        variant="outline"
                                        size={config.size}
                                        className="justify-start"
                                        onClick={() => {
                                            table.resetColumnVisibility()
                                        }}
                                    >
                                        <EyeOff className="mr-2 h-4 w-4" />
                                        Show All Columns
                                    </Button>
                                )}
                            </div>
                        </div>
                    </PopoverContent>
                </Popover>
            </div>
        </div>
    )
}
