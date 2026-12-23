import { Skeleton } from "@/components/ui/misc";

/** Shown the moment the bell is tapped, while the list loads. */
export default function Loading() {
  return (
    <div className="mx-auto w-full max-w-6xl px-4 pb-16 pt-5 lg:px-8 lg:pt-8">
      <Skeleton className="mb-5 mt-9 h-8 w-48" />
      <div className="card divide-y divide-black/5">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="flex gap-3 p-4">
            <Skeleton className="mt-1.5 h-2 w-2 rounded-full" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-3 w-1/2" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
