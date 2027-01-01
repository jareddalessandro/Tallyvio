import { Button, Center, FileButton, Group, Image, Loader, Modal, Stack, Text, UnstyledButton } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { IconCamera, IconDownload, IconFileTypePdf, IconPaperclip, IconPhoto } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import { api, saveBlob } from '../api';
import type { VehicleAttachment } from '../types';

const ACCEPT = 'image/jpeg,image/png,image/webp,application/pdf';

const isPhoto = (file: VehicleAttachment) => file.content_type.startsWith('image/');

/** Picks photos or PDFs to add. Phones also get a button that opens the camera. */
export function FilePicker({ onPick }: { onPick: (files: File[]) => void }) {
  const phone = useMediaQuery('(pointer: coarse)');
  return (
    <Group gap="xs">
      {phone && (
        <FileButton accept="image/*" capture="environment" onChange={(file) => file && onPick([file])}>
          {(props) => (
            <Button {...props} variant="default" leftSection={<IconCamera size={16} />}>
              Take a photo
            </Button>
          )}
        </FileButton>
      )}
      <FileButton accept={ACCEPT} multiple onChange={onPick}>
        {(props) => (
          <Button {...props} variant="default" leftSection={<IconPaperclip size={16} />}>
            Choose files
          </Button>
        )}
      </FileButton>
    </Group>
  );
}

/** A record's photos and PDFs as small links. A photo opens here; a PDF downloads. */
export function FileLinks({ vehicleId, files }: { vehicleId: number; files: VehicleAttachment[] }) {
  const [viewing, setViewing] = useState<VehicleAttachment | null>(null);
  const open = (file: VehicleAttachment) =>
    isPhoto(file)
      ? setViewing(file)
      : api.vehicleFile(vehicleId, file.id).then(
          (blob) => saveBlob(blob, file.name),
          (error: Error) => notifications.show({ title: 'Something went wrong', message: error.message, color: 'red' }),
        );
  return (
    <>
      {files.map((file) => {
        const Icon = isPhoto(file) ? IconPhoto : IconFileTypePdf;
        return (
          <UnstyledButton key={file.id} onClick={() => open(file)} className="hit-44" maw="100%">
            <Group gap={4} wrap="nowrap" c="var(--primary)">
              <Icon size={14} stroke={1.6} style={{ flexShrink: 0 }} aria-hidden />
              <Text size="xs" truncate>
                {file.name}
              </Text>
            </Group>
          </UnstyledButton>
        );
      })}
      <Modal opened={viewing !== null} onClose={() => setViewing(null)} title={viewing?.name} size="xl">
        {viewing && <PhotoView vehicleId={vehicleId} file={viewing} />}
      </Modal>
    </>
  );
}

function PhotoView({ vehicleId, file }: { vehicleId: number; file: VehicleAttachment }) {
  const { data: blob, error } = useQuery({
    queryKey: ['vehicle-file', vehicleId, file.id],
    queryFn: () => api.vehicleFile(vehicleId, file.id),
    staleTime: Infinity,
    // The app keeps the last result on screen while another loads; here that would be the wrong photo.
    placeholderData: undefined,
    gcTime: 60_000,
  });
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!blob) return;
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);

  if (error) return <Text size="sm">{error.message}</Text>;
  if (!blob || !url) {
    return (
      <Center mih={240}>
        <Loader />
      </Center>
    );
  }
  return (
    <Stack>
      <Image src={url} alt={file.name} radius="md" fit="contain" mah="70dvh" />
      <Group justify="flex-end">
        <Button variant="default" leftSection={<IconDownload size={16} />} onClick={() => saveBlob(blob, file.name)}>
          Download
        </Button>
      </Group>
    </Stack>
  );
}
