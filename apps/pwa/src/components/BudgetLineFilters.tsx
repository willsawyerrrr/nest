/* eslint-disable react/only-export-components -- co-locate the filters' state hook with the controls that render it. */
import { useState } from 'react'
import { ActionIcon, CloseButton, Flex, Group, Select, TextInput } from '@mantine/core'
import { useSortPreference } from '../hooks/useSortPreference'
import { budgetLineSearch, type BudgetLineSortKey } from '../lib/budgetLineSort'
import type { SortPreference } from '../lib/sort'

const SORT_STORAGE_KEY = 'budget-line-sort'
const DEFAULT_SORT: SortPreference<BudgetLineSortKey> = { key: 'default', direction: 'asc' }

const SORT_OPTIONS: { value: BudgetLineSortKey; label: string }[] = [
  { value: 'default', label: 'Default' },
  { value: 'name', label: 'Name' },
  { value: 'amount', label: 'Amount' },
]

/** The budget-item search and the remembered sort the Budget and Spending screens share. */
export function useBudgetLineFilters() {
  const [query, setQuery] = useState('')
  const sort = useSortPreference(SORT_STORAGE_KEY, DEFAULT_SORT)
  return { query, setQuery, search: budgetLineSearch(query), ...sort }
}

/** The "Search budget items" box and the sort picker with its direction toggle. */
export function BudgetLineFilters({
  filters,
}: {
  filters: ReturnType<typeof useBudgetLineFilters>
}) {
  const { query, setQuery, key, direction, setKey, toggleDirection } = filters
  return (
    <Flex direction={{ base: 'column', sm: 'row' }} gap="sm" align={{ sm: 'flex-end' }} wrap="wrap">
      <TextInput
        aria-label="Search budget items"
        placeholder="Search budget items"
        value={query}
        onChange={(event) => setQuery(event.currentTarget.value)}
        rightSection={
          query ? <CloseButton aria-label="Clear search" onClick={() => setQuery('')} /> : null
        }
        style={{ flexGrow: 1 }}
      />
      <Group gap="xs" wrap="nowrap">
        <Select
          aria-label="Sort by"
          data={SORT_OPTIONS}
          value={key}
          onChange={(value) => value && setKey(value as BudgetLineSortKey)}
          allowDeselect={false}
        />
        <ActionIcon
          variant="default"
          size="lg"
          aria-label="Toggle sort direction"
          onClick={toggleDirection}
        >
          {direction === 'asc' ? '↑' : '↓'}
        </ActionIcon>
      </Group>
    </Flex>
  )
}
