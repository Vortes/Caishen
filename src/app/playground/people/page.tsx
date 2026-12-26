import { PeopleLab } from "./people-lab";

export default async function PeoplePlayground({
  searchParams,
}: {
  searchParams: Promise<{ data?: string | string[] }>;
}) {
  const { data } = await searchParams;
  return (
    <PeopleLab initialData={typeof data === "string" ? data : undefined} />
  );
}
