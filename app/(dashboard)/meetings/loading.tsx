import { Skeleton, ListItemSkeleton, PageHeaderSkeleton } from '@/components/ui/skeleton'

export default function MeetingsLoading() {
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <PageHeaderSkeleton />
        <div className="flex gap-2.5">
          <Skeleton className="h-11 w-40 rounded-xl" />
          <Skeleton className="h-11 w-44 rounded-xl" />
        </div>
      </div>
      <div className="flex gap-2">
        <Skeleton className="h-8 w-40 rounded-full" />
        <Skeleton className="h-8 w-36 rounded-full" />
      </div>
      <div className="rounded-2xl bg-white dark:bg-charcoal border border-off-white dark:border-medium-gray/20 overflow-hidden">
        <div className="flex items-center justify-between gap-4 px-5 h-14 border-b border-off-white dark:border-medium-gray/20">
          <Skeleton className="h-5 w-64" />
          <Skeleton className="h-9 w-80 rounded-lg" />
        </div>
        <ListItemSkeleton />
        <ListItemSkeleton />
        <ListItemSkeleton />
        <ListItemSkeleton />
        <ListItemSkeleton />
      </div>
    </div>
  )
}
